/*
 * What Chimi has paid its creators. Every sweep of a coin's launch position (the keeper's daily one, or a creator's
 * own) logs FeesCollected on the locker with what it took from the pool; the locker then sends the creator their
 * share of the ETH side, rounded down, as ETH or as wrapped ETH. Adding up each sweep's creator share the way the locker works
 * it out gives what creators have been paid. Fees still sitting in a pool haven't been paid yet, so they don't count.
 */

/** One FeesCollected log: a sweep of one launch position. */
export type Sweep = { locker: string; positionId: bigint; amount0: bigint; amount1: bigint };

/** What a sweep of one position pays its creator: their share, and which side of the pool is ETH. */
export type PositionTerms = { creatorBps: number; ethIs0: boolean };

/** Positions are numbered per locker, so the same id can sit in both. */
export const positionKey = (locker: string, positionId: bigint) => `${locker.toLowerCase()}:${positionId}`;

/** The wei paid to creators across these sweeps. A position with no terms (not an ETH pair) paid nothing in ETH. */
export function paidToCreators(sweeps: Sweep[], terms: Map<string, PositionTerms>): bigint {
  let paid = 0n;
  for (const s of sweeps) {
    const t = terms.get(positionKey(s.locker, s.positionId));
    if (!t || t.creatorBps <= 0) continue;
    const eth = t.ethIs0 ? s.amount0 : s.amount1;
    paid += (eth * BigInt(t.creatorBps)) / 10_000n;
  }
  return paid;
}
