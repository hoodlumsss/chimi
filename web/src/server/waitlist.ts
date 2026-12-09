/**
 * Where the mainnet waitlist lives. In the project's Upstash Redis it is one sorted set, name → the time it joined,
 * where a name is a lowercase wallet address or email (lib/chimi/waitlist-rules.ts readContact), so a join is one small
 * write however long the list grows, and the count and a name's place are single reads (ZADD NX keeps the first time
 * a name joined). In `vite dev` without Redis a file in the system temp folder stands
 * in; in production without Redis the waitlist reads as empty and closed.
 */
import { docStore } from "@/server/store";
import { kv, kvReady } from "@/server/kv";
import type { WaitlistEntry } from "@/lib/chimi/waitlist-rules";

const KEY = "chimi:waitlist:v1";

export interface Waitlist {
  readonly open: boolean;
  count(): Promise<number>;
  entry(contact: string): Promise<WaitlistEntry | null>;
  /** Adds the wallet or email if it isn't on the list yet; either way answers with its place. */
  join(contact: string, at: number): Promise<{ entry: WaitlistEntry; added: boolean }>;
  /** Everyone in order, for the read-out at mainnet. */
  all(): Promise<{ contact: string; at: number }[]>;
}

class RedisWaitlist implements Waitlist {
  readonly open = true;

  count() {
    return kv<number>("ZCARD", KEY);
  }

  async entry(contact: string) {
    const [rank, score] = await Promise.all([kv<number | null>("ZRANK", KEY, contact), kv<string | null>("ZSCORE", KEY, contact)]);
    return rank === null || score === null ? null : { position: rank + 1, at: Number(score) };
  }

  async join(contact: string, at: number) {
    const added = (await kv<number>("ZADD", KEY, "NX", at, contact)) === 1;
    const entry = await this.entry(contact);
    if (!entry) throw new Error("waitlist write didn't stick");
    return { entry, added };
  }

  async all() {
    // WITHSCORES answers member, score, member, score…
    const flat = await kv<string[]>("ZRANGE", KEY, 0, -1, "WITHSCORES");
    const out: { contact: string; at: number }[] = [];
    for (let i = 0; i + 1 < flat.length; i += 2) out.push({ contact: flat[i]!, at: Number(flat[i + 1]) });
    return out;
  }
}

type FileList = { entries: [contact: string, at: number][] };

/** `vite dev` without Redis: the list as one small JSON file. */
class FileWaitlist implements Waitlist {
  readonly open = true;
  private readonly store = docStore<FileList>(KEY);

  private async list() {
    return (await this.store.load()).doc?.entries ?? [];
  }

  async count() {
    return (await this.list()).length;
  }

  async entry(contact: string) {
    const list = await this.list();
    const i = list.findIndex(([c]) => c === contact);
    return i < 0 ? null : { position: i + 1, at: list[i]![1] };
  }

  async join(contact: string, at: number) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const { doc, rev } = await this.store.load();
      const entries = doc?.entries ?? [];
      const i = entries.findIndex(([c]) => c === contact);
      if (i >= 0) return { entry: { position: i + 1, at: entries[i]![1] }, added: false };
      if (await this.store.save({ entries: [...entries, [contact, at]] }, rev)) return { entry: { position: entries.length + 1, at }, added: true };
    }
    throw new Error("waitlist busy");
  }

  async all() {
    return (await this.list()).map(([contact, at]) => ({ contact, at }));
  }
}

class ClosedWaitlist implements Waitlist {
  readonly open = false;
  async count() {
    return 0;
  }
  async entry() {
    return null;
  }
  async join(): Promise<never> {
    throw new Error("The waitlist isn't open on this deployment.");
  }
  async all() {
    return [];
  }
}

export function waitlist(): Waitlist {
  if (kvReady()) return new RedisWaitlist();
  if (import.meta.env.DEV) return new FileWaitlist();
  return new ClosedWaitlist();
}
