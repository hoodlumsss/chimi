import { decodeEventLog, formatEther, getAbiItem, pad, parseAbiItem, toEventSelector, zeroAddress, type Address, type Hex } from "viem";
import { BUNDLED_HOOKS, HOOK_COIN_FEE, HOOK_LP_FEE, POOL_FEE, dexesOf, erc20Abi, factoryAbi, hookLauncherAbi, hookLiquidityAbi, hookRouterAbi, isDeployed, poolAbi, type Deployment } from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import { readExplorerLogs, type ExplorerLog } from "@/lib/chimi/explorer";
import { markListed, markReceived, readReceived } from "@/lib/chimi/received";
import { blocksOf, nameSellers, routerKept, sellersFromRawTransfers, sellersFromTransfers, type Unnamed as UnnamedSale } from "@/lib/chimi/sale-rules";

export type Coin = {
  token: Address;
  name: string;
  symbol: string;
  pool: Address;
  creator: Address;
  /** The launch position, held by the locker. Its fees are what the creator claims. */
  positionId?: bigint;
  sqrtPriceX96: bigint;
  tokenIs0: boolean;
  liquidity: bigint;
  /** Pool fee tier in hundredths of a bip (10000 = 1%). Read from the pool. */
  fee?: number;
  /** The Uniswap v3 factory that made the pool: which of Chimi's DEXes the coin trades on (`dexOf` in chain.ts). */
  uniFactory?: Address;
  /**
   * Set on a hook coin (Uniswap v4 through Chimi's hook): its v4 pool id. A hook coin has no pool contract and no
   * position id, so `pool` is the coin's own address: that is what its trades and its numbers are filed under.
   * Check `isHookCoin` before using `pool` as a contract, or `dexOf` for its router and locker.
   */
  poolId?: Hex;
  /** When it launched (unix seconds), where the chain keeps it (hook coins). */
  launchedAt?: number;
  preview?: boolean;
};

/** A coin launched on Uniswap v4 through Chimi's hook, not on one of the v3 DEXes. */
export const isHookCoin = (coin: { poolId?: Hex } | null | undefined): coin is { poolId: Hex } => !!coin?.poolId;

/** Where a coin's liquidity sits: its pool, or for a hook coin the v4 PoolManager that holds every hook coin's. */
export const poolHolder = (dep: Deployment, coin: Pick<Coin, "pool" | "poolId">): Address => (isHookCoin(coin) && dep.hooks ? dep.hooks.poolManager : coin.pool);

/** "1%", "0.3%", "0.05%" from a v3 fee tier. */
export function feeLabel(fee: number = POOL_FEE) {
  return `${Number((fee / 10_000).toFixed(4))}%`;
}

/** What liquidity in a coin's pool earns of each trade, in hundredths of a bip: a v3 pool's tier, or the pool's half of a hook coin's 2%. */
export const lpFeeOf = (coin: Pick<Coin, "fee" | "poolId">): number => (isHookCoin(coin) ? HOOK_LP_FEE : (coin.fee ?? POOL_FEE));

/** "v3 · 2%", or "v4 hook · 1%" (the pool's part of a hook coin's fee). */
export const poolKindLabel = (coin: Pick<Coin, "fee" | "poolId">): string => `${isHookCoin(coin) ? "v4 hook" : "v3"} · ${feeLabel(lpFeeOf(coin))}`;

/** Whether the Liquidity pages can work on a coin's pool: any v3 pool, and a hook coin's once its liquidity contract is deployed. */
export const takesLiquidity = (dep: Deployment, coin: Pick<Coin, "poolId">): boolean => !isHookCoin(coin) || !!dep.hooks?.liquidity;

/** How many of a hook pool's added positions one read sums. More than this and the sum is short, which no pool is near. */
const ADDED_PAGE = 500n;

/**
 * What a coin's pool holds, in wei. A v3 pool's own balances. For a hook coin (the PoolManager holds every pool's
 * money together) the locked launch position's two sides plus what positions added through Chimi's liquidity
 * contract hold; liquidity added some other way isn't counted.
 */
export async function poolReserves(dep: Deployment, coin: Pick<Coin, "token" | "pool" | "poolId">): Promise<{ weth: bigint; token: bigint }> {
  if (isHookCoin(coin) && dep.hooks) {
    const { launcher, liquidity } = dep.hooks;
    const [locked, added] = await Promise.all([
      publicClient.readContract({ address: launcher, abi: hookLauncherAbi, functionName: "reservesOf", args: [coin.token] }),
      liquidity ? publicClient.readContract({ address: liquidity, abi: hookLiquidityAbi, functionName: "addedTo", args: [coin.token, 0n, ADDED_PAGE] }) : ([0n, 0n, 0n] as const),
    ]);
    return { weth: locked[0] + added[0], token: locked[1] + added[1] };
  }
  const held = (address: Address) => publicClient.readContract({ address, abi: erc20Abi, functionName: "balanceOf", args: [coin.pool] });
  const [weth, token] = await Promise.all([held(dep.weth), held(coin.token)]);
  return { weth, token };
}

const Q96 = 2n ** 96n;

export function wethPerToken(sqrtPriceX96: bigint, tokenIs0: boolean): bigint {
  if (sqrtPriceX96 === 0n) return 0n;
  const ratioX192 = sqrtPriceX96 * sqrtPriceX96;
  const one = 10n ** 18n;
  if (tokenIs0) return (ratioX192 * one) / (Q96 * Q96);
  return (Q96 * Q96 * one) / ratioX192;
}

export function fmt(wei: bigint, digits = 6): string {
  const s = formatEther(wei);
  const [w, f = ""] = s.split(".");
  return f.length > 0 ? `${w}.${f.slice(0, digits)}` : w;
}

export function short(err: unknown): string {
  if (err && typeof err === "object" && "shortMessage" in err) {
    return String((err as { shortMessage: string }).shortMessage);
  }
  if (err instanceof Error) return err.message;
  return "Transaction failed";
}

export function shortAddr(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

/** Spot estimate after the pool's fee (`fee` in hundredths of a bip, 10000 = 1%). Buying a token spends ETH. */
export function estimatedOut(amountIn: bigint, priceWethPerToken: bigint, buyingToken: boolean, fee: number = POOL_FEE): bigint {
  if (amountIn <= 0n || priceWethPerToken <= 0n) return 0n;
  const afterFee = (amountIn * BigInt(1_000_000 - fee)) / 1_000_000n;
  if (buyingToken) return (afterFee * 10n ** 18n) / priceWethPerToken;
  return (afterFee * priceWethPerToken) / 10n ** 18n;
}

/*
 * A first buy locked at launch is paid out by the pool to the creator lock, not to the creator. Every trade shown on
 * Chimi names its trader by the swap's recipient, so a swap paid to the creator lock is shown as its coin's creator's:
 * the pools' creators are noted as coins load, and toSwap swaps the lock for the creator.
 */
let creatorLock: string | undefined;
/** Contracts that take a swap's output for someone else. Being paid to one of these doesn't make a buy "received". */
let passers = new Set<string>();
const creatorOfPool = new Map<string, Address>();

/*
 * Hook coins trade through one router, which says who traded in its own event, so their trades are read from it and
 * not from a pool. Which pools are hook coins is noted as coins load; a pool given with its coin's address says so
 * itself (the two are the same), so a list that was kept from an earlier visit still reads right.
 */
let hooks: Deployment["hooks"] = BUNDLED_HOOKS;
const hookPools = new Set<string>();

function noteCreators(dep: Deployment, coins: Pick<Coin, "pool" | "creator" | "poolId">[]) {
  creatorLock = dep.creatorLock?.address.toLowerCase();
  passers = new Set(dexesOf(dep).flatMap((d) => [d.swapRouter.toLowerCase(), d.positionManager.toLowerCase()]));
  if (creatorLock) passers.add(creatorLock);
  if (dep.hooks) hooks = dep.hooks;
  for (const c of coins) {
    creatorOfPool.set(c.pool.toLowerCase(), c.creator);
    if (c.poolId) hookPools.add(c.pool.toLowerCase());
  }
}

const isHookPool = (p: { pool: string; token?: string }) => hookPools.has(p.pool.toLowerCase()) || (!!p.token && p.token.toLowerCase() === p.pool.toLowerCase());

/** The launcher to ask about a pool, when the pool is a hook coin (its own address) seen on this visit. */
export const hookLauncherOf = (pool: string): Address | undefined => (hooks && hookPools.has(pool.toLowerCase()) ? hooks.launcher : undefined);

/** Splits pools into the ones read from their own Swap logs and the hook coins read from the router. */
function byKind<P extends { pool: Address; token?: Address }>(pools: P[]): { v3: P[]; hook: P[] } {
  const v3: P[] = [];
  const hook: P[] = [];
  for (const p of pools) (hooks && isHookPool(p) ? hook : v3).push(p);
  return { v3, hook };
}

/** The trader a swap names: its recipient, or the coin's creator when the recipient is the creator lock. */
function traderOf(recipient: Address, pool: string): Address {
  if (!creatorLock || recipient.toLowerCase() !== creatorLock) return recipient;
  return creatorOfPool.get(pool.toLowerCase()) ?? recipient;
}

/** A buy paid straight to a wallet: only the transaction's sender says whether that wallet made it (received.ts). */
const paidToWallet = (swap: PoolSwap, recipient: Address | undefined) => swap.buy && recipient !== undefined && !passers.has(recipient.toLowerCase());

export async function loadCoins(dep: Deployment): Promise<Coin[]> {
  if (!isDeployed(dep)) return [];
  const length = Number(
    await publicClient.readContract({ address: dep.factory, abi: factoryAbi, functionName: "allTokensLength" }),
  );
  // Every coin is read at the same time; the client folds the reads into a few multicalls.
  const tokens = await Promise.all(
    Array.from({ length }, (_, i) =>
      publicClient.readContract({ address: dep.factory, abi: factoryAbi, functionName: "allTokens", args: [BigInt(i)] }),
    ),
  );
  const found = await Promise.all(
    tokens.map(async (token): Promise<Coin | null> => {
      try {
        const [name, symbol, pool] = await Promise.all([
          publicClient.readContract({ address: token, abi: erc20Abi, functionName: "name" }),
          publicClient.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
          publicClient.readContract({ address: dep.factory, abi: factoryAbi, functionName: "getPool", args: [token] }),
        ]);
        const [token0, slot0, fee, uniFactory] = await Promise.all([
          publicClient.readContract({ address: pool.uniPool, abi: poolAbi, functionName: "token0" }),
          publicClient.readContract({ address: pool.uniPool, abi: poolAbi, functionName: "slot0" }),
          publicClient.readContract({ address: pool.uniPool, abi: poolAbi, functionName: "fee" }).catch(() => POOL_FEE),
          publicClient.readContract({ address: pool.uniPool, abi: poolAbi, functionName: "factory" }).catch(() => undefined),
        ]);
        return {
          token,
          name,
          symbol,
          pool: pool.uniPool,
          creator: pool.creator,
          positionId: pool.positionId,
          sqrtPriceX96: slot0[0],
          tokenIs0: token0.toLowerCase() === token.toLowerCase(),
          liquidity: pool.liquidity,
          fee: Number(fee),
          uniFactory,
        };
      } catch {
        // One unreadable coin shouldn't blank the board.
        return null;
      }
    }),
  );
  // Newest first. Hook coins come after every coin of the first pad: launches moved there when they were switched on.
  const coins = [...(await loadHookCoins(dep).catch(() => [])), ...found.filter((coin): coin is Coin => coin !== null).reverse()];
  noteCreators(dep, coins);
  return coins;
}

type HookLaunch = { token: Address; creator: Address; createdAt: bigint; key: { currency0: Address } };

/** One hook coin from the launcher's record of it. `pool` is the coin's own address (see `Coin.poolId`). */
async function hookCoin(dep: Deployment, launch: HookLaunch): Promise<Coin> {
  const launcher = dep.hooks!.launcher;
  const token = launch.token;
  const [name, symbol, poolId, slot0, reserves] = await Promise.all([
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "name" }),
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
    publicClient.readContract({ address: launcher, abi: hookLauncherAbi, functionName: "poolIdOf", args: [token] }),
    publicClient.readContract({ address: launcher, abi: hookLauncherAbi, functionName: "slot0Of", args: [token] }),
    publicClient.readContract({ address: launcher, abi: hookLauncherAbi, functionName: "reservesOf", args: [token] }).catch(() => [0n, 0n] as const),
  ]);
  return {
    token,
    name,
    symbol,
    pool: token,
    creator: launch.creator,
    sqrtPriceX96: slot0[0],
    tokenIs0: launch.key.currency0.toLowerCase() === token.toLowerCase(),
    // Coins still in the pool: nonzero for as long as there is anything to buy.
    liquidity: reserves[1],
    fee: HOOK_COIN_FEE,
    poolId,
    launchedAt: Number(launch.createdAt),
  };
}

const HOOK_PAGE = 200;

/** Every hook coin, newest first. Empty where hook launches aren't deployed. */
async function loadHookCoins(dep: Deployment): Promise<Coin[]> {
  if (!dep.hooks) return [];
  const launcher = dep.hooks.launcher;
  const count = Number(await publicClient.readContract({ address: launcher, abi: hookLauncherAbi, functionName: "launchCount" }));
  const pages = await Promise.all(
    Array.from({ length: Math.ceil(count / HOOK_PAGE) }, (_, i) =>
      publicClient.readContract({ address: launcher, abi: hookLauncherAbi, functionName: "tokensPage", args: [BigInt(i * HOOK_PAGE), BigInt(HOOK_PAGE)] }),
    ),
  );
  const found = await Promise.all(pages.flat().map((launch) => hookCoin(dep, launch).catch(() => null)));
  return found.filter((coin): coin is Coin => coin !== null).reverse();
}

export async function loadCoin(dep: Deployment, token: Address): Promise<Coin | null> {
  if (!isDeployed(dep)) return null;
  const pool = await publicClient.readContract({
    address: dep.factory,
    abi: factoryAbi,
    functionName: "getPool",
    args: [token],
  });
  if (pool.uniPool === zeroAddress) {
    if (!dep.hooks) return null;
    // Not one of the first pad's: a hook coin, if the launcher knows it (it reverts for any other address).
    const launch = await publicClient.readContract({ address: dep.hooks.launcher, abi: hookLauncherAbi, functionName: "getLaunch", args: [token] }).catch(() => null);
    if (!launch || launch.token === zeroAddress) return null;
    const coin = await hookCoin(dep, launch);
    noteCreators(dep, [coin]);
    return coin;
  }
  noteCreators(dep, [{ pool: pool.uniPool, creator: pool.creator }]);
  const [name, symbol, token0, slot0, fee, uniFactory] = await Promise.all([
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "name" }),
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
    publicClient.readContract({ address: pool.uniPool, abi: poolAbi, functionName: "token0" }),
    publicClient.readContract({ address: pool.uniPool, abi: poolAbi, functionName: "slot0" }),
    publicClient.readContract({ address: pool.uniPool, abi: poolAbi, functionName: "fee" }).catch(() => POOL_FEE),
    publicClient.readContract({ address: pool.uniPool, abi: poolAbi, functionName: "factory" }).catch(() => undefined),
  ]);
  return {
    token,
    name,
    symbol,
    pool: pool.uniPool,
    creator: pool.creator,
    positionId: pool.positionId,
    sqrtPriceX96: slot0[0],
    tokenIs0: token0.toLowerCase() === token.toLowerCase(),
    liquidity: pool.liquidity,
    fee: Number(fee),
    uniFactory,
  };
}

export type PoolSwap = {
  tx: `0x${string}`;
  block: bigint;
  /** Position in the block, so two trades in one block keep their order. */
  index?: number;
  time: number;
  /** The trader: who received the coins on a buy, who sold them on a sale. */
  recipient: Address;
  buy: boolean;
  /** Someone else sent this buy and had the coins paid to `recipient`: they received them, they didn't choose to buy. */
  received?: true;
  tokenAmount: bigint;
  ethAmount: bigint;
  sqrtPriceX96: bigint;
};

const bySwapOrder = (a: PoolSwap, b: PoolSwap) =>
  a.block === b.block ? (a.index ?? 0) - (b.index ?? 0) : a.block < b.block ? -1 : 1;

export type Holder = {
  address: Address;
  balance: bigint;
};

const swapEvent = parseAbiItem(
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
);

const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

const createdEvent = parseAbiItem(
  "event InstantQuoteTokenCreated(address indexed token, address indexed creator, address pool, uint256 positionId)",
);

/** Runs at most `n` jobs at once, so a page with many pools doesn't flood the public RPC. */
function lane(n: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(job: () => Promise<T>): Promise<T> {
    if (active >= n) await new Promise<void>((go) => waiting.push(go));
    active++;
    try {
      return await job();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

const logLane = lane(6);

/** The newest `count` windows of 9,000 blocks, newest first. The public RPC answers at most 10,000 blocks of logs. */
function logSpans(latest: bigint, count: number) {
  const span = 9_000n;
  const spans: { from: bigint; to: bigint }[] = [];
  for (let i = 0; i < count; i++) {
    const to = latest - span * BigInt(i);
    if (to <= 0n) break;
    const from = to > span ? to - span + 1n : 0n;
    spans.push({ from, to });
    if (from === 0n) break;
  }
  return spans;
}

export type Launch = {
  token: Address;
  pool: Address;
  time: number;
};

export async function loadLaunches(factory: Address): Promise<Launch[]> {
  const latest = await publicClient.getBlock();
  const latestNum = latest.number;
  const latestTime = Number(latest.timestamp);
  const spans = logSpans(latestNum, 16);
  const pages = await Promise.all(
    spans.map((span) =>
      logLane(() => publicClient.getLogs({ address: factory, event: createdEvent, fromBlock: span.from, toBlock: span.to })),
    ),
  );
  const seen = new Set<string>();
  const rows: Launch[] = [];
  pages.forEach((logs, i) => {
    for (const log of logs) {
      const token = log.args.token;
      const pool = log.args.pool;
      if (!token || !pool || seen.has(token.toLowerCase())) continue;
      seen.add(token.toLowerCase());
      const block = log.blockNumber ?? spans[i]!.to;
      rows.push({ token, pool, time: latestTime - Number(latestNum - block) });
    }
  });
  rows.sort((a, b) => a.time - b.time);
  return rows;
}

type SwapLog = {
  address: Address;
  transactionHash: `0x${string}` | null;
  logIndex: number | null;
  blockNumber: bigint | null;
  args: { sender?: Address; recipient?: Address; amount0?: bigint; amount1?: bigint; sqrtPriceX96?: bigint };
};

type Unnamed = UnnamedSale<PoolSwap>;

/**
 * Names the seller on sales that were paid out through the router (see sale-rules). Reads the coin transfers
 * into the pools over the blocks those sales cover, in one request per window. A read that fails leaves the
 * router's address on the sale rather than losing the trade.
 */
async function sellersFromNode(groups: { unnamed: Unnamed[]; tokens: Map<string, Address | undefined> }[]) {
  await Promise.all(
    groups.map(({ unnamed, tokens }) =>
      logLane(async () => {
        if (unnamed.length === 0) return;
        const pools = [...new Set(unnamed.map((u) => u.pool))] as Address[];
        const coins = pools.map((pool) => tokens.get(pool));
        const { from, to } = blocksOf(unnamed);
        const logs = await publicClient.getLogs({
          // Without every coin's address the read still works; it just isn't narrowed to those contracts.
          address: coins.every(Boolean) ? (coins as Address[]) : undefined,
          event: transferEvent,
          args: { to: pools },
          fromBlock: from,
          toBlock: to,
        });
        nameSellers(unnamed, sellersFromTransfers(logs));
      }).catch(() => undefined),
    ),
  );
}

/** One Swap log as a trade seen from the coin's side. Block times assume GIWA's one-second blocks. */
function toSwap(log: SwapLog, tokenIs0: boolean, head: { number: bigint; time: number }, fallbackBlock: bigint): PoolSwap {
  const amount0 = log.args.amount0 ?? 0n;
  const amount1 = log.args.amount1 ?? 0n;
  const tokenAmt = tokenIs0 ? amount0 : amount1;
  const ethAmt = tokenIs0 ? amount1 : amount0;
  const block = log.blockNumber ?? fallbackBlock;
  return {
    tx: log.transactionHash ?? "0x",
    block,
    index: Number(log.logIndex ?? 0),
    time: head.time - Number(head.number - block),
    recipient: log.args.recipient ? traderOf(log.args.recipient, log.address) : log.address,
    buy: tokenAmt < 0n,
    tokenAmount: tokenAmt < 0n ? -tokenAmt : tokenAmt,
    ethAmount: ethAmt < 0n ? -ethAmt : ethAmt,
    sqrtPriceX96: log.args.sqrtPriceX96 ?? 0n,
  };
}

const chimiSwapEvent = getAbiItem({ abi: hookRouterAbi, name: "ChimiSwap" });
const CHIMI_SWAP_TOPIC = toEventSelector(chimiSwapEvent);

type HookSwapArgs = { token?: Address; trader?: Address; buy?: boolean; amountIn?: bigint; amountOut?: bigint; sqrtPriceX96?: bigint };

/**
 * One trade of a hook coin, from the router's own event. It names the trader itself (the launcher, when it made a
 * creator's first buy for them), and its amounts are what the trader paid and got, every fee included.
 */
function toHookSwap(args: HookSwapArgs, at: { tx: `0x${string}`; index: number; block: bigint; time: number }): PoolSwap {
  const token = (args.token ?? zeroAddress).toLowerCase();
  const trader = args.trader ?? zeroAddress;
  const buy = !!args.buy;
  return {
    tx: at.tx,
    block: at.block,
    index: at.index,
    time: at.time,
    recipient: hooks && trader.toLowerCase() === hooks.launcher.toLowerCase() ? (creatorOfPool.get(token) ?? trader) : trader,
    buy,
    tokenAmount: (buy ? args.amountOut : args.amountIn) ?? 0n,
    ethAmount: (buy ? args.amountIn : args.amountOut) ?? 0n,
    sqrtPriceX96: args.sqrtPriceX96 ?? 0n,
  };
}

const inGroups = <T,>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** The router's trade logs for these hook coins between two blocks, in as few requests as the coins fit in. */
async function hookSwapLogs(tokens: Address[], fromBlock: bigint, toBlock: bigint) {
  if (!hooks || tokens.length === 0) return [];
  const router = hooks.router;
  const pages = await Promise.all(
    inGroups(tokens, 300).map((group) => logLane(() => publicClient.getLogs({ address: router, event: chimiSwapEvent, args: { token: group }, fromBlock, toBlock }))),
  );
  return pages.flat();
}

/** Files hook-coin trade logs under their coin, oldest read first; a log already seen is skipped. */
function fileHookSwaps(logs: Awaited<ReturnType<typeof hookSwapLogs>>, out: Map<string, PoolSwap[]>, head: { number: bigint; time: number }, fallbackBlock: bigint, seen?: Set<string>) {
  for (const log of logs) {
    const key = `${log.transactionHash}:${log.logIndex}`;
    const rows = log.args.token && out.get(log.args.token.toLowerCase());
    if (!rows || seen?.has(key)) continue;
    seen?.add(key);
    const block = log.blockNumber ?? fallbackBlock;
    rows.push(toHookSwap(log.args, { tx: log.transactionHash ?? "0x", index: Number(log.logIndex ?? 0), block, time: head.time - Number(head.number - block) }));
  }
}

export async function loadSwaps(pool: Address, tokenIs0: boolean, token?: Address): Promise<PoolSwap[]> {
  return (await loadSwapsFor([{ pool, tokenIs0, token }])).get(pool.toLowerCase()) ?? [];
}

/**
 * About a day of swaps for many pools at once. Each window of blocks is one request covering every pool,
 * so a board of a hundred coins costs the same ten requests as a single coin.
 */
export async function loadSwapsFor(pools: { pool: Address; tokenIs0: boolean; token?: Address }[]): Promise<Map<string, PoolSwap[]>> {
  return (await loadSwapsThrough(pools)).byPool;
}

type PoolRef = { pool: Address; tokenIs0: boolean; token?: Address };

/** `loadSwapsFor`, and the block it read up to, so a later read can pick up from there (`loadSwapsSince`). */
export async function loadSwapsThrough(pools: PoolRef[]): Promise<{ byPool: Map<string, PoolSwap[]>; through: bigint }> {
  const out = new Map<string, PoolSwap[]>(pools.map((p) => [p.pool.toLowerCase(), []]));
  // On its way while the trades are read, so labelling them below needn't wait for it.
  if (pools.length > 0) void readReceived();
  const latest = await publicClient.getBlock();
  if (pools.length === 0) return { byPool: out, through: latest.number };
  const side = new Map(pools.map((p) => [p.pool.toLowerCase(), p.tokenIs0]));
  const tokens = new Map(pools.map((p) => [p.pool.toLowerCase(), p.token]));
  const head = { number: latest.number, time: Number(latest.timestamp) };
  const spans = logSpans(latest.number, 10);
  const kinds = byKind(pools);
  const addresses = kinds.v3.map((p) => p.pool.toLowerCase()) as Address[];
  const groups = inGroups(addresses, 300);
  const hookTokens = kinds.hook.map((p) => p.pool);
  const [pages, hookPages] = await Promise.all([
    Promise.all(
      spans.flatMap((span) =>
        groups.map((address) =>
          logLane(async () => ({ span, logs: await publicClient.getLogs({ address, event: swapEvent, fromBlock: span.from, toBlock: span.to }) })),
        ),
      ),
    ),
    Promise.all(spans.map(async (span) => ({ span, logs: await hookSwapLogs(hookTokens, span.from, span.to) }))),
  ]);
  const seen = new Set<string>();
  for (const { span, logs } of hookPages) fileHookSwaps(logs, out, head, span.to, seen);
  const unnamed = new Map<bigint, Unnamed[]>();
  const paid: PoolSwap[] = [];
  for (const { span, logs } of pages) {
    for (const log of logs) {
      const key = `${log.transactionHash}:${log.logIndex}`;
      const pool = log.address.toLowerCase();
      const rows = out.get(pool);
      if (!rows || seen.has(key)) continue;
      seen.add(key);
      const swap = toSwap(log, side.get(pool) ?? true, head, span.to);
      rows.push(swap);
      if (routerKept(swap, log.args.sender)) unnamed.set(span.to, [...(unnamed.get(span.to) ?? []), { swap, pool }]);
      if (paidToWallet(swap, log.args.recipient)) paid.push(swap);
    }
  }
  await Promise.all([sellersFromNode([...unnamed.values()].map((list) => ({ unnamed: list, tokens }))), markReceived(paid)]);
  for (const rows of out.values()) rows.sort(bySwapOrder);
  return { byPool: out, through: latest.number };
}

/** The most blocks one tail read may cover. A tab that slept longer than this takes a full read instead. */
export const TAIL_REACH = 5_000n;

/**
 * Only the swaps after block `since`, for every pool here, in one request. This is what keeps the feed live: a
 * full read costs ten requests, this costs one, so it can run every few seconds. Throws when `since` is too far
 * back for one request to cover.
 */
export async function loadSwapsSince(pools: PoolRef[], since: bigint): Promise<{ byPool: Map<string, PoolSwap[]>; through: bigint }> {
  const out = new Map<string, PoolSwap[]>(pools.map((p) => [p.pool.toLowerCase(), []]));
  const latest = await publicClient.getBlock();
  if (pools.length === 0 || latest.number <= since) return { byPool: out, through: latest.number > since ? latest.number : since };
  if (latest.number - since > TAIL_REACH) throw new Error("too far behind for a tail read");
  const side = new Map(pools.map((p) => [p.pool.toLowerCase(), p.tokenIs0]));
  const tokens = new Map(pools.map((p) => [p.pool.toLowerCase(), p.token]));
  const head = { number: latest.number, time: Number(latest.timestamp) };
  const kinds = byKind(pools);
  const groups = inGroups(kinds.v3.map((p) => p.pool.toLowerCase()) as Address[], 300);
  const [pages, hookLogs] = await Promise.all([
    Promise.all(groups.map((address) => logLane(() => publicClient.getLogs({ address, event: swapEvent, fromBlock: since + 1n, toBlock: latest.number })))),
    hookSwapLogs(kinds.hook.map((p) => p.pool), since + 1n, latest.number),
  ]);
  fileHookSwaps(hookLogs, out, head, latest.number);
  const unnamed: Unnamed[] = [];
  const paid: PoolSwap[] = [];
  for (const log of pages.flat()) {
    const pool = log.address.toLowerCase();
    const rows = out.get(pool);
    if (!rows) continue;
    const swap = toSwap(log, side.get(pool) ?? true, head, latest.number);
    rows.push(swap);
    if (routerKept(swap, log.args.sender)) unnamed.push({ swap, pool });
    if (paidToWallet(swap, log.args.recipient)) paid.push(swap);
  }
  await Promise.all([sellersFromNode([{ unnamed, tokens }]), markReceived(paid)]);
  for (const rows of out.values()) rows.sort(bySwapOrder);
  return { byPool: out, through: latest.number };
}

export async function loadHolders(token: Address, pool: Address, traders: Address[]): Promise<Holder[]> {
  const unique = [...new Set([pool, ...traders].map((a) => a.toLowerCase() as Address))];
  const balances = await Promise.all(
    unique.map((holder) =>
      publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [holder] }),
    ),
  );
  return unique
    .map((address, i) => ({ address, balance: balances[i] }))
    .filter((row) => row.balance > 0n)
    .sort((a, b) => (a.balance < b.balance ? 1 : -1));
}

export type SwapWindow = {
  swaps: PoolSwap[];
  /** Unix time the swap history is complete from. Stats for windows older than this are unknown. */
  coveredFrom: number;
  source: "explorer" | "rpc";
};

const SWAP_TOPIC = toEventSelector(swapEvent);
const TRANSFER_TOPIC = toEventSelector(transferEvent);

/** A custom RPC means a fork or a private node, whose blocks the public explorer has never seen. */
const EXPLORER_KNOWS_CHAIN = !import.meta.env.VITE_GIWA_RPC;

async function explorerLogs(address: Address, topic0: `0x${string}`, fromBlock: bigint, toBlock: bigint, topic2?: `0x${string}`, topic1?: `0x${string}`): Promise<ExplorerLog[]> {
  if (!EXPLORER_KNOWS_CHAIN) throw new Error("explorer unavailable on a custom RPC");
  return readExplorerLogs(address, topic0, fromBlock, toBlock, topic2, topic1);
}

/** The block `seconds` ago, estimated from the chain's recent pace, with a little slack. */
async function blockSecondsAgo(latest: { number: bigint; timestamp: bigint }, seconds: number) {
  const back = await publicClient.getBlock({ blockNumber: latest.number > 100_000n ? latest.number - 100_000n : 0n });
  const span = Number(latest.number - back.number) || 1;
  const secsPerBlock = Math.max(0.05, (Number(latest.timestamp) - Number(back.timestamp)) / span);
  const blocksBack = BigInt(Math.ceil(seconds / secsPerBlock) + 600);
  return latest.number > blocksBack ? latest.number - blocksBack : 0n;
}

/** The explorer's copy of `sellersFromNode`, for one pool: the coin's transfers into it, over the blocks the unnamed sales cover. */
async function sellersFromExplorer(unnamed: Unnamed[], pool: Address, token: Address | undefined) {
  if (!token) return;
  const { from, to } = blocksOf(unnamed);
  const logs = await explorerLogs(token, TRANSFER_TOPIC, from, to, pad(pool).toLowerCase() as `0x${string}`);
  nameSellers(unnamed, sellersFromRawTransfers(logs, pool));
}

// The explorer writes zero as a bare "0x".
const hexNumber = (hex: string | undefined) => (hex && hex !== "0x" ? Number(BigInt(hex)) : 0);

/** A pool's swaps between two blocks, oldest first, with the sales and buys whose wallet still has to be looked up. */
async function swapsFromExplorer(pool: Address, tokenIs0: boolean, fromBlock: bigint, toBlock: bigint, token?: Address) {
  const swaps: PoolSwap[] = [];
  const unnamed: Unnamed[] = [];
  const paid: PoolSwap[] = [];
  if (hooks && isHookPool({ pool, token })) {
    // A hook coin: the router's logs for this coin (topic 1). They name the trader, so nobody has to be looked up.
    for (const log of await explorerLogs(hooks.router, CHIMI_SWAP_TOPIC, fromBlock, toBlock, undefined, pad(pool).toLowerCase() as `0x${string}`)) {
      const topics = log.topics.filter((t): t is `0x${string}` => Boolean(t));
      const decoded = decodeEventLog({ abi: [chimiSwapEvent], data: log.data, topics: topics as [`0x${string}`, ...`0x${string}`[]] });
      swaps.push(toHookSwap(decoded.args, { tx: log.transactionHash, index: hexNumber(log.logIndex), block: BigInt(log.blockNumber), time: Number(BigInt(log.timeStamp)) }));
    }
    swaps.sort(bySwapOrder);
    return { swaps, unnamed, paid };
  }
  for (const log of await explorerLogs(pool, SWAP_TOPIC, fromBlock, toBlock)) {
    const topics = log.topics.filter((t): t is `0x${string}` => Boolean(t));
    const decoded = decodeEventLog({ abi: [swapEvent], data: log.data, topics: topics as [`0x${string}`, ...`0x${string}`[]] });
    const args = decoded.args;
    const tokenAmt = tokenIs0 ? args.amount0 : args.amount1;
    const ethAmt = tokenIs0 ? args.amount1 : args.amount0;
    const swap: PoolSwap = {
      tx: log.transactionHash,
      block: BigInt(log.blockNumber),
      index: hexNumber(log.logIndex),
      time: Number(BigInt(log.timeStamp)),
      recipient: traderOf(args.recipient, pool),
      buy: tokenAmt < 0n,
      tokenAmount: tokenAmt < 0n ? -tokenAmt : tokenAmt,
      ethAmount: ethAmt < 0n ? -ethAmt : ethAmt,
      sqrtPriceX96: args.sqrtPriceX96,
    };
    swaps.push(swap);
    if (routerKept(swap, args.sender)) unnamed.push({ swap, pool });
    if (paidToWallet(swap, args.recipient)) paid.push(swap);
  }
  swaps.sort(bySwapOrder);
  return { swaps, unnamed, paid };
}

/**
 * Swaps for the last `seconds`. The public RPC caps getLogs at ~10k blocks (~3h at 1s blocks),
 * so long windows read from the chain's Blockscout indexer. If the indexer is down, falls back
 * to the RPC scan (about a day) and reports the shorter coverage so callers can show a dash.
 */
export async function loadSwapWindow(pool: Address, tokenIs0: boolean, seconds: number, token?: Address): Promise<SwapWindow> {
  const latest = await publicClient.getBlock();
  const now = Number(latest.timestamp);
  try {
    const { swaps, unnamed, paid } = await swapsFromExplorer(pool, tokenIs0, await blockSecondsAgo(latest, seconds), latest.number, token);
    await Promise.all([unnamed.length > 0 && sellersFromExplorer(unnamed, pool, token).catch(() => undefined), markListed(paid)]);
    return { swaps, coveredFrom: now - seconds, source: "explorer" };
  } catch {
    const swaps = await loadSwaps(pool, tokenIs0, token);
    // loadSwaps reads 10 windows of 9,000 blocks.
    const back = await publicClient.getBlock({ blockNumber: latest.number > 90_000n ? latest.number - 90_000n : 0n });
    return { swaps, coveredFrom: back.number === 0n ? 0 : Number(back.timestamp), source: "rpc" };
  }
}

/**
 * The last `seconds` of swaps for many pools, for adding up what was traded. Each pool is handed to `land` as soon as
 * the explorer answers for it, so one busy pool doesn't hold up the rest; a pool it can't answer for lands as undefined.
 * Nobody's wallet is looked up, so a sale through the router still shows the router's address.
 */
export async function loadTradesOf(pools: Pick<PoolRef, "pool" | "tokenIs0" | "token">[], seconds: number, land: (pool: string, swaps: PoolSwap[] | undefined) => void): Promise<void> {
  const range = await (async () => {
    const latest = await publicClient.getBlock();
    return { from: await blockSecondsAgo(latest, seconds), to: latest.number };
  })().catch(() => undefined);
  await Promise.all(
    pools.map(async ({ pool, tokenIs0, token }) => {
      const read = range && (await swapsFromExplorer(pool, tokenIs0, range.from, range.to, token).catch(() => undefined));
      land(pool.toLowerCase(), read?.swaps);
    }),
  );
}

export type LaunchWindow = {
  launches: Launch[];
  /** Unix time the list is complete from. */
  coveredFrom: number;
  source: "explorer" | "rpc";
};

const CREATED_TOPIC = toEventSelector(createdEvent);

/** Hook coins launched since `from` (unix seconds). The launcher keeps each launch's time, so no logs are read. */
async function hookLaunchesSince(from: number): Promise<Launch[]> {
  if (!hooks) return [];
  const launcher = hooks.launcher;
  const count = Number(await publicClient.readContract({ address: launcher, abi: hookLauncherAbi, functionName: "launchCount" }));
  const pages = await Promise.all(
    Array.from({ length: Math.ceil(count / HOOK_PAGE) }, (_, i) =>
      publicClient.readContract({ address: launcher, abi: hookLauncherAbi, functionName: "tokensPage", args: [BigInt(i * HOOK_PAGE), BigInt(HOOK_PAGE)] }),
    ),
  );
  return pages
    .flat()
    .map((l) => ({ token: l.token, pool: l.token, time: Number(l.createdAt) }))
    .filter((l) => l.time >= from);
}

/** Coins launched in the last `seconds`, from the explorer, falling back to the RPC's shorter reach. */
export async function loadLaunchWindow(factory: Address, seconds: number): Promise<LaunchWindow> {
  const [window, fromHooks] = await Promise.all([padLaunchWindow(factory, seconds), hookLaunchesSince(Math.floor(Date.now() / 1000) - seconds - 600).catch(() => [])]);
  const launches = [...window.launches, ...fromHooks.filter((l) => l.time >= window.coveredFrom)].sort((a, b) => a.time - b.time);
  return { ...window, launches };
}

/** The first pad's launches in the last `seconds`. */
async function padLaunchWindow(factory: Address, seconds: number): Promise<LaunchWindow> {
  const latest = await publicClient.getBlock();
  const now = Number(latest.timestamp);
  try {
    const fromBlock = await blockSecondsAgo(latest, seconds);
    const seen = new Set<string>();
    const launches: Launch[] = [];
    for (const log of await explorerLogs(factory, CREATED_TOPIC, fromBlock, latest.number)) {
      const topics = log.topics.filter((t): t is `0x${string}` => Boolean(t));
      const decoded = decodeEventLog({ abi: [createdEvent], data: log.data, topics: topics as [`0x${string}`, ...`0x${string}`[]] });
      const token = decoded.args.token;
      if (seen.has(token.toLowerCase())) continue;
      seen.add(token.toLowerCase());
      launches.push({ token, pool: decoded.args.pool, time: Number(BigInt(log.timeStamp)) });
    }
    launches.sort((a, b) => a.time - b.time);
    return { launches, coveredFrom: now - seconds, source: "explorer" };
  } catch {
    const launches = await loadLaunches(factory);
    // loadLaunches reads 16 windows of 9,000 blocks.
    const back = await publicClient.getBlock({ blockNumber: latest.number > 144_000n ? latest.number - 144_000n : 0n });
    return { launches, coveredFrom: back.number === 0n ? 0 : Number(back.timestamp), source: "rpc" };
  }
}
