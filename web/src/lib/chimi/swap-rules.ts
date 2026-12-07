/*
 * The Swap page's side panel: which coins are "popular right now", and the 20% / 50% / Max buttons under an amount.
 * Pure, so web/test/swap.test.ts can check them.
 */

/** What the panel needs from a coin's day of trading (lib/chimi/live.ts CoinStats). */
export type DayStats = { capEth: number; volEth?: number; change?: number };

export type Popular<T> = {
  coin: T;
  /** ETH traded in the last day (0 when none, or not read yet). */
  volEth: number;
  capEth: number;
  /** Percent move over the day; undefined without trades to measure from. */
  change?: number;
  /** False while the pool's trades are still being read: no volume or move to show yet. */
  known: boolean;
};

/**
 * The most traded coins of the last day, then the biggest by market cap to fill the list when fewer than `count`
 * traded. Preview coins aren't tradable, so they're left out.
 */
export function popularCoins<T extends { token: string; preview?: boolean }>(coins: T[], stats: Record<string, DayStats | undefined>, count = 5): Popular<T>[] {
  return coins
    .filter((coin) => !coin.preview)
    .map((coin) => {
      const s = stats[coin.token.toLowerCase()];
      return { coin, volEth: s?.volEth ?? 0, capEth: s?.capEth ?? 0, change: s?.change, known: s?.volEth !== undefined };
    })
    .sort((a, b) => b.volEth - a.volEth || b.capEth - a.capEth)
    .slice(0, count);
}

/** ETH left in the wallet by the percent buttons, for the swap's gas (0.0002 ETH). */
export const GAS_RESERVE = 200_000_000_000_000n;

/** The buttons under the amount you pay. */
export const PERCENTS: [number, string][] = [
  [20, "20%"],
  [50, "50%"],
  [100, "Max"],
];

/**
 * `percent` of a balance, for the buttons under an amount. ETH keeps `reserve` back for gas, so Max never leaves the
 * wallet unable to pay for the swap; a coin has nothing to keep back.
 */
export function shareOf(balance: bigint, percent: number, reserve = 0n): bigint {
  const spendable = balance > reserve ? balance - reserve : 0n;
  return (spendable * BigInt(Math.round(percent))) / 100n;
}

/** The newest pick first, each coin once, at most `max`. Tokens are kept lowercase. */
export function pushRecent(list: string[], token: string, max = 6): string[] {
  const t = token.toLowerCase();
  return [t, ...list.filter((x) => x !== t)].slice(0, max);
}
