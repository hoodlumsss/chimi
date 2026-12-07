/*
 * The home page's Trending section: which five coins it shows, what the day's trading came to, and the few latest
 * trades its first tile lists. Pure, so web/test/trending.test.ts can check them.
 */

import type { BoardFacts } from "./board-rules";

/**
 * The coins trading most right now: the day's volume first, then the last hour's trades, then market cap, so a quiet
 * day still fills the row with the biggest coins. Preview coins can't be traded, so they're left out.
 */
export function trendingRows<T extends BoardFacts & { preview?: boolean }>(rows: readonly T[], count = 5): T[] {
  return rows
    .filter((r) => !r.preview)
    .slice()
    .sort((a, b) => (b.volEth ?? 0) - (a.volEth ?? 0) || b.hour - a.hour || b.capEth - a.capEth || a.order - b.order)
    .slice(0, count);
}

/** ETH traded across every coin over the last day. */
export function dayVolume(rows: readonly Pick<BoardFacts, "volEth">[]): number {
  let total = 0;
  for (const r of rows) total += r.volEth ?? 0;
  return total;
}

type Stamped = { time: number; block: bigint; index?: number };

/** The newest trades of the last day (`now` in unix seconds), newest first. */
export function newestTrades<T extends { swap: Stamped }>(items: readonly T[], now: number, count = 3, window = 24 * 60 * 60): T[] {
  return items
    .filter((i) => now - i.swap.time < window)
    .slice()
    .sort((a, b) => b.swap.time - a.swap.time || Number(b.swap.block - a.swap.block) || (b.swap.index ?? 0) - (a.swap.index ?? 0))
    .slice(0, count);
}
