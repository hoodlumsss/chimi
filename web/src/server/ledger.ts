/**
 * Keeps the trade record (rules in lib/chimi/ledger-rules.ts): one small document per wallet, plus a cursor saying how
 * far along the chain the reader has got. Like the points book there is no indexer. When someone opens a wallet's page
 * and the cursor is more than FRESH_MS old, this reads the chain from where it stopped, up to a budget per request.
 *
 * It starts at the factory's own block, so the record covers every trade ever made on Chimi, and it reads up to GIWA's
 * "safe" head, so a trade it counts can't be undone by a reorg. Wallet documents are written before the cursor moves,
 * and each wallet skips trades it has already counted, so a request that dies halfway does no harm.
 *
 * The cursor also keeps which recent buys were only received (sale-rules.ts), for the pages that read swaps themselves.
 */
import { formatEther, parseAbiItem, type Address } from "viem";
import deployment from "../../public/deployments.json";
import { dexesOf, factoryAbi, giwaChain, hookLauncherAbi, poolAbi, type Deployment } from "@/lib/chimi/chain";
import {
  LEDGER_VERSION,
  byChainOrder,
  emptyWallet,
  noteReceived,
  record,
  startReceived,
  type LedgerCursor,
  type ReceivedBuy,
  type Trade,
  type WalletBook,
} from "@/lib/chimi/ledger-rules";
import { creditOf, tradeKey, type ReceivedList } from "@/lib/chimi/sale-rules";
import { blockTime, swapFacts } from "@/server/blocks";
import { env } from "@/server/env";
import { kvMGetJson, kvReady } from "@/server/kv";
import { chimiSwapEvent, giwa, swapEvent } from "@/server/points";
import { docStore, takeLock } from "@/server/store";

const KEY = "chimi:ledger:v1";
const SPAN = 9_000; // GIWA's RPC serves up to 10,000 blocks per log query
const PARALLEL = 4; // spans read at once
const MAX_SPANS = 40; // ~4 days of chain per request: the public RPC limits how fast it can be read
const TIME_BUDGET_MS = 6_500;
const FRESH_MS = 20_000;
const BEHIND_S = 15 * 60; // further than this from now, the reader is still catching up
const CATCH_UP_GAP_MS = 5_000; // and while it is, this is the least time between two reads
const WRITES_AT_ONCE = 16;

const walletStore = (wallet: string) => docStore<WalletBook>(`${KEY}:w:${wallet.toLowerCase()}`);

const mine = (c: LedgerCursor) => c.version === LEDGER_VERSION && c.chainId === giwaChain.id && c.factory === deployment.factory.toLowerCase();

export type TraderRecord = {
  wallet: string;
  /** Null when the wallet has never traded on Chimi (or the reader hasn't reached its first trade yet). */
  book: WalletBook | null;
  /** Every trade up to this block and time is counted; 0 until the reader has run once. */
  through: number;
  throughTs: number;
  /** The first block the record covers. */
  start: number;
  /** False when there is nowhere to keep the record (no Redis), and then it never fills. */
  writable: boolean;
};

/** Where the reader stands, after bringing it closer to the chain's head when it has fallen behind. */
async function freshCursor(): Promise<{ cursor: LedgerCursor | null; writable: boolean }> {
  const store = docStore<LedgerCursor>(KEY);
  const { doc, rev } = await store.load();
  let cursor = doc && mine(doc) ? doc : null;
  // Fresh means read moments ago and close to the head. While it is still working through old blocks (the first
  // fill, or after a long quiet spell) requests carry it further, a few seconds apart.
  const age = cursor ? Date.now() - cursor.updatedAt : Infinity;
  const behind = !cursor || Date.now() / 1000 - cursor.throughTs > BEHIND_S;
  const fresh = age < (behind ? CATCH_UP_GAP_MS : FRESH_MS);
  if (store.writable && !fresh) {
    // One request reads the chain at a time; the others answer from what is already saved.
    const release = await takeLock(`${KEY}:lock`, 30_000).catch((e: unknown) => {
      console.error("[ledger]", "couldn't take the lock, so the trade record wasn't brought up to date:", e instanceof Error ? e.message : e);
      return null;
    });
    if (release) {
      try {
        const next = await advance(cursor);
        const saved = await store.save(next, rev).catch((e: unknown) => {
          // The wallets' own documents are kept, so answer with what was read. The next request reads the same blocks
          // again, and each wallet skips what it has counted.
          console.error("[ledger]", `COULDN'T SAVE how far the trade record got (block ${next.through}):`, e instanceof Error ? e.message : e);
          return true;
        });
        cursor = saved ? next : ((await store.load()).doc ?? next);
      } catch (e) {
        console.error("[ledger]", e instanceof Error ? e.message : e);
      } finally {
        await release();
      }
    }
  }
  return { cursor, writable: store.writable };
}

/** One wallet's trade record, with the reader brought closer to the chain's head first when it has fallen behind. */
export async function traderRecord(wallet: string): Promise<TraderRecord> {
  const { cursor, writable } = await freshCursor();
  const { doc: book } = await walletStore(wallet).load();
  return {
    wallet: wallet.toLowerCase(),
    book: book && book.version === LEDGER_VERSION ? { ...book, recent: marked(book.recent, cursor) } : null,
    through: cursor?.through ?? 0,
    throughTs: cursor?.throughTs ?? 0,
    start: cursor?.start ?? 0,
    writable,
  };
}

/**
 * A wallet's latest trades with every received buy marked. Those counted before the reader looked at who sent them have
 * no mark of their own, but the cursor's list knows the ones of the last two days.
 */
function marked(trades: Trade[], cursor: LedgerCursor | null): Trade[] {
  const keys = new Set(cursor?.received?.map((r) => r.key));
  return trades.map((t) => (!t.received && keys.has(tradeKey(t.tx, t.i)) ? { ...t, received: true } : t));
}

/**
 * The received buys of the last two days, for the browser: it reads the chain's swaps itself, and a Swap log doesn't
 * say who sent it. The block range is empty until the reader has a list.
 */
export async function receivedBuys(): Promise<ReceivedList> {
  const { cursor } = await freshCursor();
  if (!cursor?.received) return { from: 1, through: 0, keys: [] };
  return { from: cursor.receivedFrom ?? cursor.start, through: cursor.through, keys: cursor.received.map((r) => r.key) };
}

export type FeedTrade = Trade & { wallet: string };

export type Feed = {
  /** The latest trades by the wallets asked for, newest first. */
  trades: FeedTrade[];
  through: number;
  throughTs: number;
  writable: boolean;
};

/** The latest trades made by any of these wallets, newest first: what a "following" feed shows. Not what they received. */
export async function tradeFeed(wallets: string[], limit = 60): Promise<Feed> {
  const { cursor, writable } = await freshCursor();
  const list = [...new Set(wallets.map((w) => w.toLowerCase()))];
  const trades: FeedTrade[] = [];
  for (const [i, book] of (await walletBooks(list)).entries()) {
    if (book?.version !== LEDGER_VERSION) continue;
    const own = marked(book.recent, cursor).filter((t) => !t.received);
    for (const trade of own.slice(-limit)) trades.push({ ...trade, wallet: list[i]! });
  }
  trades.sort((a, b) => byChainOrder(b, a));
  return { trades: trades.slice(0, limit), through: cursor?.through ?? 0, throughTs: cursor?.throughTs ?? 0, writable };
}

/**
 * Which of these wallets have ever bought this coin. Like the other readers it first brings the record closer to the
 * chain's head when it has fallen behind, so the answer doesn't depend on someone having opened a trader's page
 * lately. The last few minutes are still missing; the coin's page fills those in from the trades it has read itself.
 */
export async function everBought(token: string, wallets: string[]): Promise<string[]> {
  const list = [...new Set(wallets.map((w) => w.toLowerCase()))];
  if (list.length === 0) return [];
  await freshCursor();
  const coin = token.toLowerCase();
  const books = await walletBooks(list);
  return list.filter((_, i) => books[i]?.version === LEDGER_VERSION && (books[i]?.coins[coin]?.buys ?? 0) > 0);
}

/** Many wallets' documents at once: one Redis read for all of them. */
async function walletBooks(wallets: string[]): Promise<(WalletBook | null)[]> {
  if (wallets.length === 0) return [];
  if (kvReady()) return kvMGetJson<WalletBook>(wallets.map((w) => `${KEY}:w:${w}`));
  return Promise.all(wallets.map(async (w) => (await walletStore(w).load()).doc));
}

/**
 * The block the factory was created in. Nothing can have traded before it. CHIMI_LEDGER_START sets it by hand;
 * otherwise the chain's explorer is asked once and the answer is kept in the cursor.
 */
async function factoryBlock(): Promise<number> {
  const fixed = Number(env("CHIMI_LEDGER_START"));
  if (Number.isInteger(fixed) && fixed > 0) return fixed;
  const url = `${giwaChain.blockExplorers.default.url}/api?module=contract&action=getcontractcreation&contractaddresses=${deployment.factory}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
  const body = (await res.json().catch(() => null)) as { result?: { blockNumber?: string }[] } | null;
  const block = Number(body?.result?.[0]?.blockNumber);
  if (!res.ok || !Number.isInteger(block) || block <= 0) throw new Error("couldn't find the factory's first block; set CHIMI_LEDGER_START");
  return block;
}

async function advance(prev: LedgerCursor | null): Promise<LedgerCursor> {
  const started = Date.now();
  const client = giwa();
  const head = await client.getBlock({ blockTag: "safe" });
  const headNum = Number(head.number);

  let cursor: LedgerCursor;
  if (prev) {
    cursor = structuredClone(prev);
    startReceived(cursor);
  } else {
    const start = Math.min(await factoryBlock(), headNum);
    cursor = {
      version: LEDGER_VERSION,
      chainId: giwaChain.id,
      factory: deployment.factory.toLowerCase(),
      start,
      through: start - 1,
      throughTs: 0,
      tokens: 0,
      pools: {},
      updatedAt: 0,
      received: [],
      receivedFrom: start,
    };
  }

  // Coins launched since the last read. The factory's list only grows, and a pool that is newer than the safe head
  // simply has no swaps in the blocks read below yet.
  const factory = deployment.factory as Address;
  const length = Number(await client.readContract({ address: factory, abi: factoryAbi, functionName: "allTokensLength" }));
  if (length > cursor.tokens) {
    const index = Array.from({ length: length - cursor.tokens }, (_, i) => BigInt(cursor.tokens + i));
    const tokens = await client.multicall({
      allowFailure: false,
      contracts: index.map((i) => ({ address: factory, abi: factoryAbi, functionName: "allTokens", args: [i] }) as const),
    });
    const pools = await client.multicall({
      allowFailure: false,
      contracts: tokens.map((t) => ({ address: factory, abi: factoryAbi, functionName: "getPool", args: [t] }) as const),
    });
    const token0 = await client.multicall({
      allowFailure: false,
      contracts: pools.map((p) => ({ address: p.uniPool, abi: poolAbi, functionName: "token0" }) as const),
    });
    tokens.forEach((token, i) => {
      cursor.pools[pools[i]!.uniPool.toLowerCase()] = {
        token: token.toLowerCase(),
        wethIs0: token0[i]!.toLowerCase() === deployment.weth.toLowerCase(),
      };
    });
    cursor.tokens = length;
  }

  // Swaps on every Chimi pool, a few spans at a time. Whose trade each one is follows sale-rules.ts creditOf.
  const pools = Object.keys(cursor.pools) as Address[];
  for (let spans = 0; cursor.through < headNum && spans < MAX_SPANS && Date.now() - started < TIME_BUDGET_MS; spans += PARALLEL) {
    const from = cursor.through + 1;
    let to = Math.min(headNum, from + SPAN * PARALLEL - 1);
    let received: ReceivedBuy[] = [];
    try {
      if (pools.length > 0 || hooks) ({ to, received } = await readStretch(client, cursor, pools, from, to));
    } catch (e) {
      // Usually the RPC's rate limit. Keep everything read before this stretch; the next request carries on from here.
      console.error("[ledger]", `stopped at block ${from}:`, e instanceof Error ? e.message.split("\n")[0] : e);
      break;
    }
    cursor.through = to;
    noteReceived(cursor, received);
  }
  if (cursor.through >= cursor.start) {
    // GIWA makes a block a second, which is close enough if the block itself can't be read just now.
    const guess = Number(head.timestamp) - (headNum - cursor.through);
    cursor.throughTs = (await blockTime(client, cursor.through)) ?? guess;
  }
  cursor.updatedAt = Date.now();
  return cursor;
}

const routers = new Set(dexesOf(deployment as Deployment).flatMap((d) => [d.swapRouter, d.positionManager]).map((a) => a.toLowerCase()));
/** A creator's first buy can be paid to the lock at launch. It stays under the lock's own address: nobody holds it yet. */
const lock = (deployment as Deployment).creatorLock?.address.toLowerCase();

/*
 * Hook coins (../hooks) trade through one router, whose own log names the coin and the trader. A creator's first buy is
 * made by the launcher: it is the creator's trade, or the hook launcher's own lock's while it is locked there.
 */
const hooks = (deployment as Deployment).hooks;
const lockedEvent = parseAbiItem("event Locked(uint256 indexed id, address indexed token, address indexed creator, uint256 amount, uint64 start, uint64 cliffEnd, uint64 vestEnd)");
const hookCreators = new Map<string, string>(); // by coin, both lowercase

async function hookCreator(client: ReturnType<typeof giwa>, token: string): Promise<string> {
  const known = hookCreators.get(token);
  if (known) return known;
  const launch = await client.readContract({ address: hooks!.launcher, abi: hookLauncherAbi, functionName: "getLaunch", args: [token as Address] });
  const creator = launch.creator.toLowerCase();
  hookCreators.set(token, creator);
  return creator;
}

/** The hook coins' trades between two blocks, each under the wallet it belongs to. */
async function hookTrades(client: ReturnType<typeof giwa>, ranges: number[][]) {
  if (!hooks) return [];
  const { router, firstBuyLock } = hooks;
  const [logs, locks] = await Promise.all([
    Promise.all(ranges.map(([a, b]) => client.getLogs({ address: router, event: chimiSwapEvent, fromBlock: BigInt(a!), toBlock: BigInt(b!), strict: true }))).then((f) => f.flat()),
    Promise.all(ranges.map(([a, b]) => client.getLogs({ address: firstBuyLock, event: lockedEvent, fromBlock: BigInt(a!), toBlock: BigInt(b!), strict: true }))).then((f) => f.flat()),
  ]);
  const lockedIn = new Set(locks.map((l) => l.transactionHash.toLowerCase()));
  const launcher = hooks.launcher.toLowerCase();
  const hookLock = hooks.firstBuyLock.toLowerCase();
  return Promise.all(
    logs.map(async (log) => {
      const { token, trader, buy, amountIn, amountOut } = log.args;
      const coin = token.toLowerCase();
      const by = trader.toLowerCase();
      const wallet = by !== launcher ? by : lockedIn.has(log.transactionHash.toLowerCase()) ? hookLock : await hookCreator(client, coin);
      // Signed the way a pool's Swap log is: what the pool pays out is negative.
      return { ...log, token: coin, recipient: wallet, named: true as boolean, buy, weth: buy ? amountIn : -amountOut, coin: buy ? -amountOut : amountIn };
    }),
  );
}

/**
 * Reads every swap between two blocks and adds each to its trader's document. Answers with the block it got to
 * (blocks.ts) and the buys it found that someone else sent.
 */
async function readStretch(client: ReturnType<typeof giwa>, cursor: LedgerCursor, pools: Address[], from: number, to: number) {
  const ranges = Array.from({ length: Math.ceil((to - from + 1) / SPAN) }, (_, i) => [from + i * SPAN, Math.min(to, from + (i + 1) * SPAN - 1)]);
  const logs = (
    await Promise.all(
      ranges.flatMap(([a, b]) =>
        chunks(pools, 500).map((address) => client.getLogs({ address, event: swapEvent, fromBlock: BigInt(a!), toBlock: BigInt(b!), strict: true })),
      ),
    )
  ).flat();
  const swaps = logs.flatMap((log) => {
    const pool = cursor.pools[log.address.toLowerCase()];
    if (!pool) return [];
    const { amount0, amount1 } = log.args;
    const [weth, coin] = pool.wethIs0 ? [amount0, amount1] : [amount1, amount0];
    // The pool paying the coin out is someone buying it.
    return coin === 0n ? [] : [{ ...log, token: pool.token, recipient: log.args.recipient.toLowerCase(), named: false as boolean, weth, coin, buy: coin < 0n }];
  });
  const all = [...swaps, ...(await hookTrades(client, ranges)).filter((s) => s.coin !== 0n)];
  const facts = await swapFacts(client, all, (s) => !s.named && s.recipient !== lock && (s.buy || routers.has(s.recipient)), to);
  const byWallet = new Map<string, Trade[]>();
  const received: ReceivedBuy[] = [];
  for (const { log, time, sender } of facts.swaps) {
    const credit: { wallet: string; received?: true } | undefined = log.named || log.recipient === lock ? { wallet: log.recipient } : creditOf(log, sender, routers);
    if (!credit) continue;
    const { wallet, ...label } = credit;
    const list = byWallet.get(wallet) ?? [];
    byWallet.set(wallet, list);
    list.push({
      t: time,
      b: Number(log.blockNumber),
      i: log.logIndex,
      tx: log.transactionHash,
      token: log.token,
      buy: log.buy,
      tokens: Number(formatEther(log.buy ? -log.coin : log.coin)),
      eth: Number(formatEther(log.weth < 0n ? -log.weth : log.weth)),
      ...label,
    });
    if (label.received) received.push({ key: tradeKey(log.transactionHash, log.logIndex), b: Number(log.blockNumber) });
  }
  await writeTrades(byWallet);
  return { to: facts.to, received };
}

/** Adds each wallet's new trades to its document. A wallet that has already counted a trade leaves it out. */
async function writeTrades(byWallet: Map<string, Trade[]>) {
  const jobs = [...byWallet.entries()];
  for (const group of chunks(jobs, WRITES_AT_ONCE)) {
    await Promise.all(
      group.map(async ([wallet, trades]) => {
        const store = walletStore(wallet);
        const sorted = [...trades].sort(byChainOrder);
        // The lock means nobody else is writing; one retry covers a write that raced anyway.
        for (let attempt = 0; attempt < 2; attempt++) {
          const { doc, rev } = await store.load();
          const book = doc && doc.version === LEDGER_VERSION ? doc : emptyWallet(wallet);
          let changed = false;
          for (const trade of sorted) changed = record(book, trade) || changed;
          if (!changed) return;
          const saved = await store.save(book, rev).catch((e: unknown) => {
            throw new Error(`couldn't save trades for ${wallet}: ${e instanceof Error ? e.message : e}`);
          });
          if (saved) return;
        }
        throw new Error(`couldn't save trades for ${wallet}`);
      }),
    );
  }
}

const chunks = <T,>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
