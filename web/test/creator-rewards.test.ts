import assert from "node:assert/strict";
import { test } from "node:test";
import { paidToCreators, positionKey, type PositionTerms } from "../src/lib/chimi/creator-rewards-rules.ts";

const OLD = "0x" + "a".repeat(40);
const NEW = "0x" + "B".repeat(40);

test("takes the creator's share of the ETH side only, on whichever side ETH is", () => {
  const terms = new Map<string, PositionTerms>([
    [positionKey(OLD, 1n), { creatorBps: 7_000, ethIs0: false }],
    [positionKey(NEW, 1n), { creatorBps: 8_000, ethIs0: true }],
  ]);
  const paid = paidToCreators(
    [
      { locker: OLD, positionId: 1n, amount0: 5_000n, amount1: 1_000n },
      { locker: NEW, positionId: 1n, amount0: 1_000n, amount1: 9_999n },
    ],
    terms,
  );
  assert.equal(paid, 700n + 800n);
});

test("rounds each sweep down on its own, as the locker does", () => {
  const terms = new Map<string, PositionTerms>([[positionKey(OLD, 2n), { creatorBps: 7_000, ethIs0: true }]]);
  const sweep = { locker: OLD, positionId: 2n, amount0: 3n, amount1: 0n };
  // 3 × 70% = 2.1 → 2 each time, not 6.3 → 6 for the three together.
  assert.equal(paidToCreators([sweep, sweep, sweep], terms), 6n);
  assert.equal(paidToCreators([{ ...sweep, amount0: 1n }], terms), 0n);
});

test("the same id in two lockers is two positions; unknown or creatorless positions pay nothing", () => {
  const terms = new Map<string, PositionTerms>([
    [positionKey(NEW, 3n), { creatorBps: 7_000, ethIs0: true }],
    [positionKey(OLD, 4n), { creatorBps: 0, ethIs0: true }],
  ]);
  const paid = paidToCreators(
    [
      { locker: OLD, positionId: 3n, amount0: 1_000n, amount1: 0n },
      { locker: NEW.toLowerCase(), positionId: 3n, amount0: 1_000n, amount1: 0n },
      { locker: OLD, positionId: 4n, amount0: 1_000n, amount1: 0n },
    ],
    terms,
  );
  assert.equal(paid, 700n);
});
