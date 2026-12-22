import { createPublicClient, http } from "viem";
import { giwaChain } from "@/lib/chimi/chain";
import type { PoolSwap } from "@/lib/chimi/market";
import { sortBuys, tradeKey, type ReceivedList } from "@/lib/chimi/sale-rules";

/*
 * Which buys were only received: someone else sent them and had the coins paid to the wallet the swap names (see
 * sale-rules). A Swap log doesn't say who sent it, so the answer comes from two places. The server's trade record lists
 * the received buys of the last two days; it stops a few minutes short of the chain's head, and for the buys after that
 * the node is asked who sent the transaction, all of them in one request, each once.
 *
 * New trades wait a moment for the answer, so they normally appear with the right label. When it takes longer they
 * appear as the wallet's own buy, as before, and are put right when the answer comes: a third label for "not known yet"
 * would make almost every new trade change its words on screen.
 */

/** The longest a read of new trades waits for this. */
const WAIT_MS = 1_500;
const LIST_TTL_MS = 60_000;
/** How long after an answer that didn't come, or didn't cover everything, the rest is tried again. */
const RETRY_MS = 30_000;
/** Transactions looked up in one go: one request to the node. */
const ASK_MAX = 50;
const SENDERS_MAX = 5_000;
const PENDING_MAX = 500;

/** Calls made in the same moment travel in one request. */
const client = createPublicClient({
  chain: giwaChain,
  transport: http(import.meta.env.VITE_GIWA_RPC || undefined, { batch: { batchSize: ASK_MAX }, retryCount: 1 }),
});

let list: ReceivedList | undefined;
let listAt = 0;
let listJob: Promise<void> | undefined;

/** Fetches the server's list when there is none or it is a minute old. Never fails: without it, the node is asked. */
export function readReceived(): Promise<void> {
  if (listJob) return listJob;
  if (Date.now() - listAt < LIST_TTL_MS) return Promise.resolve();
  listJob = fetch("/api/feed?received=1", { signal: AbortSignal.timeout(10_000) })
    .then((res) => (res.ok ? (res.json() as Promise<ReceivedList>) : undefined))
    .then((found) => {
      if (Array.isArray(found?.keys)) list = found;
    })
    .catch(() => undefined)
    .finally(() => {
      listAt = Date.now();
      listJob = undefined;
    });
  return listJob;
}

/** Who sent each transaction, lowercase. A transaction's sender never changes, so it is asked for once. */
const senders = new Map<string, string>();

async function askNode(buys: PoolSwap[]) {
  const newest = [...buys].sort((a, b) => (a.block < b.block ? 1 : a.block > b.block ? -1 : 0));
  const hashes = [...new Set(newest.map((s) => s.tx))].slice(0, ASK_MAX);
  await Promise.all(
    hashes.map((hash) =>
      client
        .getTransaction({ hash })
        .then((tx) => senders.set(hash.toLowerCase(), tx.from.toLowerCase()))
        .catch(() => undefined),
    ),
  );
  for (const oldest of senders.keys()) {
    if (senders.size <= SENDERS_MAX) break;
    senders.delete(oldest);
  }
}

const listeners = new Set<(keys: ReadonlySet<string>) => void>();

/** Tells `listener` the keys (tradeKey) of trades already on screen that turned out to be received. */
export function onReceived(listener: (keys: ReadonlySet<string>) => void) {
  listeners.add(listener);
}

const waiting = new Map<string, PoolSwap>();
let timer: ReturnType<typeof setTimeout> | undefined;

/** Marks what can be told about these buys, asking for the rest. `shown` says whether they are on screen by now. */
async function settle(buys: PoolSwap[], shown: () => boolean) {
  const mark = () => {
    const { received, ask } = sortBuys(buys, list, senders);
    const fresh = received.filter((s) => !s.received);
    for (const s of fresh) s.received = true;
    if (fresh.length > 0 && shown()) {
      const keys = new Set(fresh.map((s) => tradeKey(s.tx, s.index)));
      for (const tell of listeners) tell(keys);
    }
    return ask;
  };
  // A list a few minutes old still answers for the blocks it covers, so only the first one is waited for.
  const job = readReceived();
  if (!list) await job;
  let left = mark();
  if (left.length > 0) {
    await askNode(left);
    left = mark();
  }
  const open = new Set(left);
  for (const s of buys) {
    const key = tradeKey(s.tx, s.index);
    if (open.has(s)) waiting.set(key, s);
    else waiting.delete(key);
  }
  for (const oldest of waiting.keys()) {
    if (waiting.size <= PENDING_MAX) break;
    waiting.delete(oldest);
  }
  if (waiting.size > 0) timer ??= setTimeout(retry, RETRY_MS);
}

function retry() {
  timer = undefined;
  if (document.visibilityState === "visible") void settle([...waiting.values()], () => true);
  else timer = setTimeout(retry, RETRY_MS);
}

/** Marks the received ones among these buys, which aren't on screen yet. Takes WAIT_MS at most. */
export async function markReceived(buys: PoolSwap[]): Promise<void> {
  if (buys.length === 0) return;
  let shown = false;
  await Promise.race([settle(buys, () => shown), new Promise((go) => setTimeout(go, WAIT_MS))]);
  shown = true;
}

/** The same for a long history, from the server's list alone: only the last two days of it can be told apart. */
export async function markListed(buys: PoolSwap[]): Promise<void> {
  const job = readReceived();
  if (!list) await Promise.race([job, new Promise((go) => setTimeout(go, WAIT_MS))]);
  for (const s of sortBuys(buys, list, senders).received) s.received = true;
}
