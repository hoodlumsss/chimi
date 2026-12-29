/**
 * The CHIMI holder rewards (contracts/src/ChimiFlywheel.sol). Each KST day the flywheel's holder half is paid out in
 * ETH to the wallets that held at least MIN_HOLD CHIMI on average over the day, in proportion to that average. An
 * average over the whole day, not a balance at one moment, so buying just before the payout and selling just after
 * earns next to nothing. Pure, so the keeper and node's tests share one copy.
 */
export const MIN_HOLD = 10_000n * 10n ** 18n;
/** Payouts smaller than this stay in the holder half for another day. */
export const DUST = 10n ** 12n;
/** Wallets paid in one transaction. */
export const BATCH = 150;
const KST_OFFSET_S = 9 * 3600;
const DAY_S = 86_400;

/** The KST day a unix time (seconds) falls in, as a day number since 1970-01-01 KST. The flywheel's `period`. */
export const periodOf = (ts: number) => Math.floor((ts + KST_OFFSET_S) / DAY_S);

/** Where a period starts and ends, in unix seconds: [start, end). */
export const periodBounds = (period: number) => {
  const start = period * DAY_S - KST_OFFSET_S;
  return { start, end: start + DAY_S };
};

/** A period's KST date, YYYY-MM-DD. */
export const periodDate = (period: number) => new Date((periodBounds(period).start + KST_OFFSET_S) * 1000).toISOString().slice(0, 10);

export type ChimiTransfer = { from: string; to: string; value: bigint; time: number; block: bigint; index: number };

const ZERO = "0x0000000000000000000000000000000000000000";

/**
 * Each wallet's average CHIMI balance over [start, end), worked backwards from what it held at a later moment and the
 * transfers between `start` and that moment. Wallets are lowercase. A wallet that held nothing all day is left out.
 */
export function averageBalances(balancesNow: Map<string, bigint>, transfers: readonly ChimiTransfer[], start: number, end: number): Map<string, bigint> {
  const balance = new Map<string, bigint>();
  for (const [wallet, amount] of balancesNow) balance.set(wallet.toLowerCase(), amount);
  const get = (w: string) => balance.get(w) ?? 0n;
  const newestFirst = [...transfers].sort((a, b) => (a.block === b.block ? b.index - a.index : a.block > b.block ? -1 : 1));

  // Undo everything from `end` on, to get the balances as the day closed.
  let i = 0;
  for (; i < newestFirst.length && newestFirst[i]!.time >= end; i++) undo(newestFirst[i]!);

  // Then walk back through the day, adding up balance × seconds held for each wallet a transfer touches.
  const area = new Map<string, bigint>();
  const since = new Map<string, number>();
  const settle = (w: string, at: number) => {
    const from = since.get(w) ?? end;
    if (from > at) area.set(w, (area.get(w) ?? 0n) + get(w) * BigInt(from - at));
    since.set(w, at);
  };
  for (; i < newestFirst.length && newestFirst[i]!.time >= start; i++) {
    const t = newestFirst[i]!;
    for (const w of [t.from.toLowerCase(), t.to.toLowerCase()]) if (w !== ZERO) settle(w, t.time);
    undo(t);
  }
  for (const w of new Set([...balance.keys(), ...since.keys()])) settle(w, start);

  const span = BigInt(end - start);
  const out = new Map<string, bigint>();
  for (const [w, a] of area) if (a > 0n) out.set(w, a / span);
  return out;

  function undo(t: ChimiTransfer) {
    const from = t.from.toLowerCase();
    const to = t.to.toLowerCase();
    if (to !== ZERO) balance.set(to, get(to) - t.value);
    if (from !== ZERO) balance.set(from, get(from) + t.value);
  }
}

/** The wallets a day's rewards go to: an average of at least `minHold`, and not one of `excluded`. */
export function eligible(averages: Map<string, bigint>, excluded: ReadonlySet<string>, minHold = MIN_HOLD): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const [w, avg] of averages) if (avg >= minHold && !excluded.has(w.toLowerCase())) out.set(w.toLowerCase(), avg);
  return out;
}

export type Payout = { wallet: string; amount: bigint };

/**
 * `total` shared in proportion to `weights`, rounded down, so the payouts never add up to more than `total`.
 * Payouts under `dust` are left out (they stay for another day). Biggest first, then by address, so the same inputs
 * always give the same batches.
 */
export function shareOut(total: bigint, weights: Map<string, bigint>, dust = DUST): Payout[] {
  let sum = 0n;
  for (const w of weights.values()) sum += w;
  if (total <= 0n || sum === 0n) return [];
  const out: Payout[] = [];
  for (const [wallet, weight] of weights) {
    const amount = (total * weight) / sum;
    if (amount >= dust) out.push({ wallet, amount });
  }
  return out.sort((a, b) => (a.amount === b.amount ? (a.wallet < b.wallet ? -1 : 1) : a.amount > b.amount ? -1 : 1));
}

export function batches<T>(list: readonly T[], size = BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** True for an account with code that is a contract, not an EOA with an EIP-7702 delegation (0xef0100…). */
export function isContractCode(code: string | undefined): boolean {
  if (!code || code === "0x") return false;
  return !code.toLowerCase().startsWith("0xef0100");
}

/*
 * What the burns may pay and spend (server/flywheel.ts). The keeper runs every hour at a known time, so each buy is
 * guarded against someone pushing the price up just before it: it waits when the price is above its recent average, and
 * it is kept too small to be worth the trouble. ETH that isn't spent stays in its contract for the next run.
 */

/** Minutes past the hour the keeper runs at (the cron in vite.config.ts). The first run of a KST day is at 00:10. */
export const RUN_MINUTE = 10;
const HOUR_MS = 3_600_000;

/** When the keeper runs next, in ms. */
export const nextRunMs = (nowMs: number) => (Math.floor((nowMs - RUN_MINUTE * 60_000) / HOUR_MS) + 1) * HOUR_MS + RUN_MINUTE * 60_000;

/** When it next sweeps the pools' fees and passes them on, in ms: on the first run after midnight KST. */
export const nextSweepMs = (nowMs: number) => (periodBounds(periodOf(Math.floor(nowMs / 1000) - RUN_MINUTE * 60)).end + RUN_MINUTE * 60) * 1000;

/** What a run does once a KST day, besides the burns it does every time. */
export const DAILY = ["sweep", "shares", "payout", "hooks"] as const;
export type Daily = (typeof DAILY)[number];
/** The day's work done so far. A step that failed isn't in it, so the next run tries it again. */
export type DayDone = { day: number; done: Daily[] };

/** Which of the day's steps are still to do. */
export const stillToDo = (doc: DayDone | undefined, day: number): Set<Daily> => new Set(DAILY.filter((step) => doc?.day !== day || !doc.done.includes(step)));

/**
 * The order burns are taken in when there are more than a run can do: the coin that has waited longest since its last
 * burn first (one that never burned before any other), and the fullest burner first among those. `turns` is when each
 * coin last burned, by lowercase address.
 */
export function burnOrder<T extends { coin: string; pending: bigint }>(due: readonly T[], turns: Record<string, number>): T[] {
  const last = (c: T) => turns[c.coin.toLowerCase()] ?? 0;
  return [...due].sort((a, b) => last(a) - last(b) || (a.pending === b.pending ? 0 : a.pending > b.pending ? -1 : 1));
}

/** The most ETH spent on one coin in a KST day, over every run and every burn that buys it. */
export const DAY_LIMIT = 25n * 10n ** 16n;
/** Below this a burn waits for more (it costs the keeper gas). */
export const MIN_BURN = 10n ** 14n;
/**
 * One run spends at most 1/200 of the ETH side of a pool. On a v3 pool, a buy of a share x of that side moves the price
 * by (1 + x)² − 1, so 0.5% of it moves the price 1.0025%, and a little less once the pool has kept its fee.
 */
export const RUN_SHARE = 200n;
/** A burn waits when the price is more than this far above its average, in hundredths of a percent. */
export const MAX_ABOVE_BPS = 200n;

const Q96 = 2n ** 96n;
const ONE = 10n ** 18n;
const least = (...amounts: bigint[]) => amounts.reduce((a, b) => (b < a ? b : a));

/** How many coins one ETH buys at a pool's price, before the fee, in wei of the coin. */
export function coinsPerEth(sqrtPriceX96: bigint, wethIs0: boolean): bigint {
  if (sqrtPriceX96 <= 0n) return 0n;
  const squared = sqrtPriceX96 * sqrtPriceX96;
  return wethIs0 ? (squared * ONE) / (Q96 * Q96) : (Q96 * Q96 * ONE) / squared;
}

/** The ETH side of a pool's liquidity at its price: what a buy is measured against to know how far it moves the price. */
export function ethDepth(sqrtPriceX96: bigint, liquidity: bigint, wethIs0: boolean): bigint {
  if (sqrtPriceX96 <= 0n) return 0n;
  return wethIs0 ? (liquidity * Q96) / sqrtPriceX96 : (liquidity * sqrtPriceX96) / Q96;
}

/** A Swap log of a Uniswap v3 pool: the price and liquidity are those it left behind. */
export type SwapLog = { block: bigint; index: number; amount0: bigint; amount1: bigint; sqrtPriceX96: bigint; liquidity: bigint };

/**
 * The price just before a swap, never higher than it really was, so a single push in a quiet pool can't pass for the
 * price the pool always had. The coins a buy took out say how far it moved the price: at most as far as in the launch
 * liquidity alone (`locked`), which can't leave the pool, while the liquidity in the log may have been added for a
 * moment to make a push look small. Before a sale the price was higher; how much doesn't matter here.
 */
function priceBefore(s: SwapLog, wethIs0: boolean, locked: bigint): bigint {
  const coins = wethIs0 ? s.amount1 : s.amount0;
  const liquidity = locked > 0n && (s.liquidity === 0n || locked < s.liquidity) ? locked : s.liquidity;
  if (coins >= 0n || liquidity === 0n) return s.sqrtPriceX96;
  if (wethIs0) return s.sqrtPriceX96 + (-coins * Q96) / liquidity;
  return (liquidity * Q96 * s.sqrtPriceX96) / (liquidity * Q96 - coins * s.sqrtPriceX96);
}

/**
 * How many coins one ETH bought in a pool on average over the blocks (from, to], from the pool's Swap logs in them:
 * each price counts for as long as it stood (GIWA makes a block a second). With no swaps, the price `now` stood all
 * along. It averages coins per ETH rather than ETH per coin, so a price pushed sky-high for a minute counts for a minute
 * and no more.
 */
export function averageCoinsPerEth(swaps: readonly SwapLog[], span: { from: bigint; to: bigint; now: bigint; wethIs0: boolean; locked: bigint }): bigint {
  const { from, to, now, wethIs0, locked } = span;
  const inOrder = [...swaps].sort((a, b) => (a.block === b.block ? a.index - b.index : a.block < b.block ? -1 : 1));
  if (inOrder.length === 0 || to <= from) return coinsPerEth(now, wethIs0);
  let price = priceBefore(inOrder[0]!, wethIs0, locked);
  let at = from;
  let sum = 0n;
  for (const s of inOrder) {
    sum += coinsPerEth(price, wethIs0) * (s.block - at);
    at = s.block;
    price = s.sqrtPriceX96;
  }
  sum += coinsPerEth(price, wethIs0) * (to - at);
  return sum / (to - from);
}

export type BurnCheck = {
  /** ETH waiting to buy the coin. */
  waiting: bigint;
  /** Coins per ETH at the pool's price now, and on average lately. */
  now: bigint;
  average: bigint;
  /** The ETH side of the pool. */
  depth: bigint;
  /** ETH already spent on this coin by this run, and by every run this KST day. */
  thisRun: bigint;
  today: bigint;
};

/** How much a burn may spend right now, or why it waits. */
export function planBurn(c: BurnCheck): { amountIn: bigint } | { skipped: string } {
  if (c.waiting < MIN_BURN) return { skipped: `${c.waiting} wei waiting is under the minimum` };
  if (c.now <= 0n) return { skipped: "the pool has no price" };
  if (c.average * 10_000n > c.now * (10_000n + MAX_ABOVE_BPS)) {
    const above = Number((c.average * 10_000n) / c.now - 10_000n) / 100;
    return { skipped: `the price is ${above.toFixed(2)}% above its recent average` };
  }
  if (DAY_LIMIT - c.today < MIN_BURN) return { skipped: "today's limit for this coin is spent" };
  const amountIn = least(c.waiting, DAY_LIMIT - c.today, c.depth / RUN_SHARE - c.thisRun);
  if (amountIn < MIN_BURN) return { skipped: "this run's share of the pool is spent, or too small to buy with" };
  return { amountIn };
}

/**
 * Whether a dry run got what the price just checked promises, after the pool's fee, to within 2%. It doesn't when the
 * price moved in between, or when the pool runs thin right after its price.
 */
export function dryRunAgrees(amountIn: bigint, out: bigint, now: bigint, fee: number): boolean {
  const promised = (amountIn * now * BigInt(1_000_000 - fee)) / (ONE * 1_000_000n);
  return out * 100n >= promised * 98n;
}

/** What a KST day's burns have spent on each coin (lowercase address → wei). Only the current day is kept. */
export type SpentDay = { day: number; wei: Record<string, string> };

export const spentOn = (doc: SpentDay | null, day: number, coin: string): bigint => (doc?.day === day ? BigInt(doc.wei[coin.toLowerCase()] ?? "0") : 0n);

/** The day's count with `wei` more spent on a coin, or less when it's negative. A new day starts from nothing. */
export function addSpent(doc: SpentDay | null, day: number, coin: string, wei: bigint): SpentDay {
  const total = spentOn(doc, day, coin) + wei;
  return { day, wei: { ...(doc?.day === day ? doc.wei : {}), [coin.toLowerCase()]: (total > 0n ? total : 0n).toString() } };
}
