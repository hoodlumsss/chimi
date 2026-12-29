/**
 * Keeps the points book (rules in lib/chimi/points-rules.ts). There is no indexer: whenever someone asks for points and
 * the book is more than FRESH_MS old, it reads the chain from where it stopped, up to a budget per request, and saves.
 * It reads up to GIWA's "safe" head (a few minutes behind), so a swap it counts can't be undone by a reorg.
 */
import { createPublicClient, formatEther, http, parseAbiItem, type Address } from "viem";
import deployment from "../../public/deployments.json";
import { dexesOf, factoryAbi, giwaChain, hookLauncherAbi, poolAbi, type Deployment } from "@/lib/chimi/chain";
import { followingOf, type FollowsState } from "@/lib/chimi/follow-rules";
import { readProfiles } from "@/lib/chimi/identity";
import {
  CREATOR_SHARE,
  DAILY_POOL,
  MIN_TRADE_ETH,
  closable,
  closeDays,
  emptyBook,
  keepProfiles,
  sameSettings,
  score,
  shownWallets,
  trimBook,
  unanswered,
  type PointsFile,
  type PointsSettings,
  type Lead,
  type Profile,
  type ScoredSwap,
} from "@/lib/chimi/points-rules";
import { creditOf } from "@/lib/chimi/sale-rules";
import { blockTime, swapFacts } from "@/server/blocks";
import { tell } from "@/server/inbox";
import { docStore, takeLock } from "@/server/store";

const KEY = "chimi:points:v1";
const SPAN = 9_000; // GIWA's RPC serves up to 10,000 blocks per log query
const PARALLEL = 6; // spans read at once
const MAX_SPANS = 96; // ~10 days of chain per request, if the time budget allows
const TIME_BUDGET_MS = 8_000;
const FRESH_MS = 15_000;
const PROFILE_TTL_MS = 30 * 60_000;
const PROFILE_BATCH = 300;

export const swapEvent = parseAbiItem(
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
);

/** A trade through the hook coins' router: it names the coin and who traded (the launcher, for a creator's first buy). */
export const chimiSwapEvent = parseAbiItem("event ChimiSwap(address indexed token, address indexed trader, bool buy, uint256 amountIn, uint256 amountOut, uint160 sqrtPriceX96)");
const HOOK_PAGE = 200;

export const giwa = () =>
  // GIWA_RPC points the server at another node, such as a local fork.
  createPublicClient({ chain: giwaChain, transport: http(process.env.GIWA_RPC || undefined, { batch: true }) });

export const pointsSettings = (): PointsSettings => ({
  chainId: giwaChain.id,
  factory: deployment.factory.toLowerCase(),
  dailyPool: DAILY_POOL,
  creatorShare: CREATOR_SHARE,
  seasonStart: process.env.CHIMI_SEASON_START || "2026-10-25",
});

/**
 * The points book, brought up to date first when it's stale. `file` is null until the first read finishes; `writable`
 * is false when there's nowhere to keep it (no Redis), and then it never fills.
 */
export async function currentPoints(): Promise<{ file: PointsFile | null; writable: boolean }> {
  const store = docStore<PointsFile>(KEY);
  const settings = pointsSettings();
  const { doc, rev } = await store.load();
  const book = doc && sameSettings(doc, settings) ? doc : null;
  const out = (file: PointsFile | null) => ({ file, writable: store.writable });
  if (!store.writable || (book && Date.now() - book.updatedAt < FRESH_MS)) return out(book);
  // One request reads the chain at a time; the others get the book as it is.
  const release = await takeLock(`${KEY}:lock`, 30_000).catch((e: unknown) => {
    console.error("[points]", "couldn't take the lock, so the book wasn't brought up to date:", e instanceof Error ? e.message : e);
    return null;
  });
  if (!release) return out(book);
  try {
    const leads: Lead[] = [];
    const next = await advance(book, settings, leads);
    let saved: boolean;
    try {
      saved = await store.save(next, rev);
    } catch (e) {
      // What was read is still right, so answer with it. The next request reads the same blocks again and tries again.
      const size = `${Math.round(JSON.stringify(next).length / 1024)} KB`;
      console.error("[points]", `COULDN'T SAVE the points book (${size}, read up to block ${next.through}):`, e instanceof Error ? e.message : e);
      return out(next);
    }
    if (saved) {
      // Each wallet that led a buy hears of it, once the book that counted it is kept.
      await tell(
        leads.map((l) => ({
          wallet: l.leader,
          item: { kind: "led" as const, key: `led:${l.token}:${l.follower}:${l.ts}`, time: l.ts * 1000, from: l.follower, token: l.token, eth: l.eth },
        })),
      );
      return out(next);
    }
    return out((await store.load()).doc ?? next);
  } catch (e) {
    console.error("[points]", e instanceof Error ? e.message : e);
    return out(book);
  } finally {
    await release();
  }
}

/** Brings the book up to the chain's head. Every buy that followed a followed wallet's is added to `leads`. */
async function advance(prev: PointsFile | null, settings: PointsSettings, leads: Lead[]): Promise<PointsFile> {
  const started = Date.now();
  const client = giwa();
  const head = await client.getBlock({ blockTag: "safe" });
  const headNum = Number(head.number);

  let book: PointsFile;
  if (prev) book = structuredClone(prev);
  else {
    // Start at the season's first block (GIWA makes one a second), or at the head if the season hasn't begun.
    const startTs = Date.parse(`${settings.seasonStart}T00:00:00+09:00`) / 1000;
    const start = Math.max(1, headNum - Math.max(0, Number(head.timestamp) - startTs));
    book = emptyBook(settings, start - 1, 0);
  }

  // Coins launched since the last read. The factory's list only grows.
  const length = Number(
    await client.readContract({ address: deployment.factory as Address, abi: factoryAbi, functionName: "allTokensLength", blockNumber: head.number }),
  );
  if (length > book.tokens) {
    const index = Array.from({ length: length - book.tokens }, (_, i) => BigInt(book.tokens + i));
    const tokens = await client.multicall({
      allowFailure: false,
      blockNumber: head.number,
      contracts: index.map((i) => ({ address: deployment.factory as Address, abi: factoryAbi, functionName: "allTokens", args: [i] }) as const),
    });
    const pools = await client.multicall({
      allowFailure: false,
      blockNumber: head.number,
      contracts: tokens.map((t) => ({ address: deployment.factory as Address, abi: factoryAbi, functionName: "getPool", args: [t] }) as const),
    });
    const token0 = await client.multicall({
      allowFailure: false,
      blockNumber: head.number,
      contracts: pools.map((p) => ({ address: p.uniPool, abi: poolAbi, functionName: "token0" }) as const),
    });
    tokens.forEach((token, i) => {
      book.pools[pools[i]!.uniPool.toLowerCase()] = {
        token: token.toLowerCase(),
        creator: pools[i]!.creator.toLowerCase(),
        wethIs0: token0[i]!.toLowerCase() === deployment.weth.toLowerCase(),
      };
    });
    book.tokens = length;
  }

  // Hook-launched coins since the last read. They have no pool contract, so each is kept under its own address.
  const d = deployment as Deployment;
  if (d.hooks) {
    const launcher = d.hooks.launcher;
    const count = Number(await client.readContract({ address: launcher, abi: hookLauncherAbi, functionName: "launchCount", blockNumber: head.number }));
    for (let at = book.hooked ?? 0; at < count; at += HOOK_PAGE) {
      const page = await client.readContract({ address: launcher, abi: hookLauncherAbi, functionName: "tokensPage", args: [BigInt(at), BigInt(HOOK_PAGE)], blockNumber: head.number });
      for (const launch of page) {
        book.pools[launch.token.toLowerCase()] = {
          token: launch.token.toLowerCase(),
          creator: launch.creator.toLowerCase(),
          wethIs0: launch.key.currency0.toLowerCase() === deployment.weth.toLowerCase(),
        };
      }
    }
    book.hooked = count;
  }

  // Swaps on every Chimi pool, a span at a time. A swap pays out to its recipient, which is the trader when it sent the
  // transaction too (sale-rules.ts creditOf). When a router took the output to unwrap it, the trader is whoever sent the
  // transaction. A first buy locked at launch pays out to the creator lock, so the same goes for it: the trader is the
  // creator, whose own coin earns them nothing.
  // Only real pools are asked for Swap logs: a hook coin sits under its own address and trades through the router.
  const pools = Object.keys(book.pools).filter((p) => book.pools[p]!.token !== p) as Address[];
  const passers = new Set(
    [...dexesOf(d).flatMap((x) => [x.swapRouter, x.positionManager]), ...(d.creatorLock ? [d.creatorLock.address] : [])].map((a) => a.toLowerCase()),
  );
  // Who follows whom, as it stands now: a followed wallet earns when a follower buys a coin after it (points-rules).
  // If the list can't be read, the swaps still score; they just lead nobody this time.
  const follows = await docStore<FollowsState>("chimi:follows:v1")
    .load()
    .then((loaded) => loaded.doc)
    .catch(() => null);
  const following = (wallet: string) => followingOf(follows ?? undefined, wallet);
  for (let spans = 0; book.through < headNum && spans < MAX_SPANS && Date.now() - started < TIME_BUDGET_MS; spans += PARALLEL) {
    const from = book.through + 1;
    let to = Math.min(headNum, from + SPAN * PARALLEL - 1);
    if (pools.length > 0 || d.hooks) {
      let swaps: ScoredSwap[];
      try {
        ({ swaps, to } = await readSwaps(client, book, pools, passers, from, to));
      } catch (e) {
        // Usually the RPC's rate limit. Keep everything read before this stretch; the next request carries on from here.
        console.error("[points]", `stopped at block ${from}:`, e instanceof Error ? e.message.split("\n")[0] : e);
        break;
      }
      for (const swap of swaps) {
        const lead = score(book, swap, following);
        if (lead) leads.push(lead);
        // Every block before this swap's has been read, so the book has got at least this far.
        book.throughTs = Math.max(book.throughTs, swap.ts);
      }
    }
    book.through = to;
  }
  // The time decides which days are over, so it is never guessed: without an answer it stays at the last swap read.
  book.throughTs = book.through === headNum ? Number(head.timestamp) : ((await blockTime(client, book.through)) ?? book.throughTs);

  // Close the days the book has read past, checking each trader's Dojang now. A day with a wallet the node didn't answer
  // about stays open for the next request, which only asks about those that are still missing.
  const closing = closable(book);
  if (closing.length > 0) {
    const asked = Date.now();
    const ask = new Set(closing.flatMap((day) => unanswered(book, day)));
    const fresh = await profilesOf(client, [...ask]);
    keepProfiles(book, fresh);
    closeDays(
      book,
      (w) => {
        const profile = ask.has(w) ? fresh[w] : book.profiles[w];
        return profile && !profile.unknown ? profile.verified : undefined;
      },
      asked,
    );
    for (const day of closable(book)) {
      const missing = unanswered(book, day).length;
      console.error("[points]", `${day.day} stays open: no answer about ${missing} of its ${Object.keys(day.weights).length} wallets`);
    }
  }
  trimBook(book);

  // Names and Dojangs for the boards: today's traders and everyone with points, missing ones first.
  const now = Date.now();
  const stale = [...shownWallets(book)]
    .filter((w) => !book.profiles[w] || now - book.profiles[w]!.at > PROFILE_TTL_MS)
    .sort((a, b) => (book.profiles[a]?.at ?? 0) - (book.profiles[b]?.at ?? 0))
    .slice(0, PROFILE_BATCH);
  keepProfiles(book, await profilesOf(client, stale));

  book.updatedAt = Date.now();
  return book;
}

/** Wallets' Dojangs and names. When the read fails outright nobody gets an answer, and the book keeps what it had. */
const profilesOf = (client: ReturnType<typeof giwa>, wallets: string[]) =>
  readProfiles(client, wallets).catch((e: unknown): Record<string, Profile> => {
    console.error("[points]", "couldn't read Dojangs and names:", e instanceof Error ? e.message.split("\n")[0] : e);
    return {};
  });

/**
 * Every swap between two blocks that can count, as the points see it and in chain order: who led a buy depends on what
 * came before it. `to` is the block it got to (blocks.ts).
 */
async function readSwaps(client: ReturnType<typeof giwa>, book: PointsFile, pools: Address[], passers: ReadonlySet<string>, from: number, to: number) {
  const ranges = Array.from({ length: Math.ceil((to - from + 1) / SPAN) }, (_, i) => [from + i * SPAN, Math.min(to, from + (i + 1) * SPAN - 1)]);
  const logs = (
    await Promise.all(
      ranges.flatMap(([a, b]) =>
        chunks(pools, 500).map((address) => client.getLogs({ address, event: swapEvent, fromBlock: BigInt(a!), toBlock: BigInt(b!), strict: true })),
      ),
    )
  ).flat();
  const swaps = logs.flatMap((log) => {
    const pool = book.pools[log.address.toLowerCase()];
    if (!pool) return [];
    const { recipient, amount0, amount1 } = log.args;
    const [weth, coin] = pool.wethIs0 ? [amount0, amount1] : [amount1, amount0];
    // The pool paying the coin out is someone buying it.
    return [{ ...log, pool, recipient, eth: Number(formatEther(weth < 0n ? -weth : weth)), buy: coin < 0n, named: undefined as string | undefined }];
  });
  // Hook coins: one log on their router per trade, which says who traded. The launcher stands in for a creator's first
  // buy, and that is the creator's own trade.
  const hooks = (deployment as Deployment).hooks;
  const hookLogs = hooks
    ? (await Promise.all(ranges.map(([a, b]) => client.getLogs({ address: hooks.router, event: chimiSwapEvent, fromBlock: BigInt(a!), toBlock: BigInt(b!), strict: true })))).flat()
    : [];
  const hookSwaps = hookLogs.flatMap((log) => {
    const pool = book.pools[log.args.token.toLowerCase()];
    if (!pool) return [];
    const { trader, buy, amountIn, amountOut } = log.args;
    const named = hooks && trader.toLowerCase() === hooks.launcher.toLowerCase() ? pool.creator : trader.toLowerCase();
    return [{ ...log, pool, recipient: trader, eth: Number(formatEther(buy ? amountIn : amountOut)), buy, named: named as string | undefined }];
  });
  const facts = await swapFacts(
    client,
    [...swaps, ...hookSwaps].filter((s) => s.eth >= MIN_TRADE_ETH),
    // Only a buy, or a trade a router took the output of, says too little without its sender. The hook coins' router
    // names the trader itself.
    (s) => !s.named && (s.buy || passers.has(s.recipient.toLowerCase())),
    to,
  );
  return {
    to: facts.to,
    swaps: facts.swaps.flatMap(({ log: { pool, recipient, eth, buy, named }, time, sender }): ScoredSwap[] => {
      const credit = named ? { wallet: named } : creditOf({ recipient, buy }, sender, passers);
      return credit ? [{ ...credit, creator: pool.creator, eth, ts: time, token: pool.token, buy }] : [];
    }),
  };
}

const chunks = <T,>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
