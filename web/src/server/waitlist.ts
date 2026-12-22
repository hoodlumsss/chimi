/**
 * Where the mainnet waitlist lives. In the project's Upstash Redis it is two sorted sets, name → the time it joined
 * (names as lib/chimi/waitlist-rules.ts readContact keeps them, lowercase): the line, which wallets join, and the
 * emails. Emails used to join the line as well, and those stay in it so the wallets behind them keep their place. A
 * join is one small write however long the list grows, the count is a single read, and a name that joins again keeps
 * its first time. In `vite dev` without Redis two files in the system temp folder stand in, worked by the
 * same rules; in production without Redis the waitlist reads as empty and closed.
 */
import { PLACE_AGAIN_MS, goneName, placeAgain, withName, withoutName, type Kept, type WaitlistEntry } from "@/lib/chimi/waitlist-rules";
import { kv, kvReady } from "@/server/kv";
import { docStore, WRITE_TRIES, writePause, type DocStore } from "@/server/store";

const LINE = "chimi:waitlist:v1";
const EMAILS = "chimi:waitlist:email:v1";

export interface Waitlist {
  readonly open: boolean;
  /** How long the line is. The emails aren't in it: a count that moved with them would tell whether an email was new. */
  count(): Promise<number>;
  /** Whether this wallet is in the line. */
  has(wallet: string): Promise<boolean>;
  /**
   * Puts the wallet at the end of the line and answers with its place and how long the line is. Null when it was in it
   * already, unless it joined moments ago (PLACE_AGAIN_MS): then the first answer may have got lost, and it's told again.
   */
  joinWallet(wallet: string, at: number): Promise<(WaitlistEntry & { count: number }) | null>;
  /** Keeps the email. Says nothing of whether it was there, and does the same work either way. */
  joinEmail(email: string, at: number): Promise<void>;
  /** Takes a name off and leaves everyone else's place as it was. False when it wasn't on the list. */
  remove(contact: string): Promise<boolean>;
  /** Both sets in order, the line with what stands in for those taken off (listRows makes the list to read). */
  all(): Promise<{ line: Kept[]; emails: Kept[] }>;
}

// Puts a new wallet last in line, whatever its server's clock says, and answers with its place and time (withName in
// waitlist-rules.ts). In one go, because the place is told only here and has to be right from then on. A wallet that
// joined moments ago is told its place again (placeAgain); any other that is in the line already gets nothing.
const JOIN = `local had = redis.call('ZSCORE', KEYS[1], ARGV[2])
if had then
  if tonumber(ARGV[1]) - tonumber(had) > tonumber(ARGV[3]) then return false end
  return { redis.call('ZRANK', KEYS[1], ARGV[2]) + 1, had, redis.call('ZCARD', KEYS[1]) }
end
local at = ARGV[1]
local last = redis.call('ZRANGE', KEYS[1], -1, -1, 'WITHSCORES')[2]
if last and tonumber(last) >= tonumber(at) then
  at = string.format('%.0f', tonumber(last) + 1)
end
redis.call('ZADD', KEYS[1], at, ARGV[2])
local count = redis.call('ZCARD', KEYS[1])
return { count, at, count }`;

// Swaps a name in the line for its stand-in (goneName), at the same time, and drops it from the emails.
const REMOVE = `local at = redis.call('ZSCORE', KEYS[1], ARGV[1])
if at then
  redis.call('ZREM', KEYS[1], ARGV[1])
  redis.call('ZADD', KEYS[1], at, ARGV[2])
end
local mail = redis.call('ZREM', KEYS[2], ARGV[1])
if at or mail == 1 then return 1 end
return 0`;

/** Part of a sorted set, first to last. WITHSCORES answers member, score, member, score… */
async function range(key: string, from: number, to: number) {
  const flat = await kv<string[]>("ZRANGE", key, from, to, "WITHSCORES");
  const out: Kept[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push([flat[i]!, Number(flat[i + 1])]);
  return out;
}

class RedisWaitlist implements Waitlist {
  readonly open = true;

  count() {
    return kv<number>("ZCARD", LINE);
  }

  async has(wallet: string) {
    return (await kv<string | null>("ZSCORE", LINE, wallet)) !== null;
  }

  async joinWallet(wallet: string, at: number) {
    const told = await kv<[place: number, at: string, count: number] | null>("EVAL", JOIN, 1, LINE, at, wallet, PLACE_AGAIN_MS);
    return told && { position: told[0], at: Number(told[1]), count: told[2] };
  }

  async joinEmail(email: string, at: number) {
    await kv("ZADD", EMAILS, "NX", at, email);
  }

  async remove(contact: string) {
    const rank = await kv<number | null>("ZRANK", LINE, contact);
    const near = rank === null ? [] : await range(LINE, Math.max(0, rank - 1), rank);
    return (await kv<number>("EVAL", REMOVE, 2, LINE, EMAILS, contact, goneName(near, contact, crypto.randomUUID()))) === 1;
  }

  async all() {
    const [line, emails] = await Promise.all([range(LINE, 0, -1), range(EMAILS, 0, -1)]);
    return { line, emails };
  }
}

type FileList = { entries: Kept[] };

/** `vite dev` without Redis: each set as one small JSON file. */
class FileWaitlist implements Waitlist {
  readonly open = true;
  private readonly line = docStore<FileList>(LINE);
  private readonly emails = docStore<FileList>(EMAILS);

  private async read(store: DocStore<FileList>) {
    return (await store.load()).doc?.entries ?? [];
  }

  /** Changes one set, again if another change landed in between. Null when `make` finds nothing to change. */
  private async change(store: DocStore<FileList>, make: (entries: Kept[]) => Kept[] | null) {
    for (let attempt = 0; attempt < WRITE_TRIES; attempt++) {
      await writePause(attempt);
      const { doc, rev } = await store.load();
      const entries = make(doc?.entries ?? []);
      if (!entries || (await store.save({ entries }, rev))) return entries;
    }
    throw new Error("waitlist busy");
  }

  async count() {
    return (await this.read(this.line)).length;
  }

  async has(wallet: string) {
    return (await this.read(this.line)).some(([name]) => name === wallet);
  }

  async joinWallet(wallet: string, at: number) {
    const line = (await this.change(this.line, (entries) => withName(entries, wallet, at))) ?? (await this.read(this.line));
    const place = placeAgain(line, wallet, at);
    return place && { ...place, count: line.length };
  }

  async joinEmail(email: string, at: number) {
    await this.change(this.emails, (entries) => withName(entries, email, at));
  }

  async remove(contact: string) {
    const line = await this.change(this.line, (entries) => withoutName(entries, contact, crypto.randomUUID()));
    const emails = await this.change(this.emails, (entries) => (entries.some(([name]) => name === contact) ? entries.filter(([name]) => name !== contact) : null));
    return !!line || !!emails;
  }

  async all() {
    const [line, emails] = await Promise.all([this.read(this.line), this.read(this.emails)]);
    return { line, emails };
  }
}

class ClosedWaitlist implements Waitlist {
  readonly open = false;
  async count() {
    return 0;
  }
  async has() {
    return false;
  }
  async joinWallet(): Promise<never> {
    throw new Error("The waitlist isn't open on this deployment.");
  }
  async joinEmail(): Promise<never> {
    throw new Error("The waitlist isn't open on this deployment.");
  }
  async remove() {
    return false;
  }
  async all() {
    return { line: [], emails: [] };
  }
}

export function waitlist(): Waitlist {
  if (kvReady()) return new RedisWaitlist();
  if (import.meta.env.DEV) return new FileWaitlist();
  return new ClosedWaitlist();
}
