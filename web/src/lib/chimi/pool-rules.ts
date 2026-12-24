/*
 * The Pools table's sums, apart from the page. A pool's volume comes from two copies of its trades: the explorer's
 * 30 days, which leaves some out, and the last day from the node, which has them all. Pure, so it's tested on its own
 * (web/test/pools.test.ts).
 */

type Trade = { tx: string; index?: number; time: number; ethAmount: bigint };

/** ETH traded since `since` (unix seconds). A trade in more than one list counts once, at the first list's time. */
export function tradedEth(since: number, ...lists: (readonly Trade[] | null | undefined)[]): number {
  const seen = new Set<string>();
  let wei = 0n;
  for (const trade of lists.flatMap((list) => list ?? [])) {
    const key = `${trade.tx}:${trade.index ?? 0}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (trade.time >= since) wei += trade.ethAmount;
  }
  return Number(wei) / 1e18;
}

/** What a year at the last day's pace would pay in fees, in percent of what's in the pool. `fee` is in millionths. */
export function poolApr(volDayEth: number, tvlEth: number, fee: number): number | undefined {
  return tvlEth > 0 ? ((volDayEth * (fee / 1_000_000) * 365) / tvlEth) * 100 : undefined;
}

/** Biggest (or smallest) first; rows whose number isn't known go last either way, and ties fall back to `tie`, biggest first. */
export function byNumber<R>(value: (row: R) => number | undefined, desc: boolean, tie: (row: R) => number | undefined) {
  return (a: R, b: R) => {
    const av = value(a);
    const bv = value(b);
    if (av === bv) return (tie(b) ?? -1) - (tie(a) ?? -1);
    if (av === undefined) return 1;
    if (bv === undefined) return -1;
    return desc ? bv - av : av - bv;
  };
}
