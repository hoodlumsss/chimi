import assert from "node:assert/strict";
import { test } from "node:test";
import { clampHolderBps, launchShares, maxHolderBps, splitFromLock } from "../src/lib/chimi/fee-rules.ts";
import {
  ANTI_SNIPE_STOPS,
  afterCut,
  antiSnipeAt,
  antiSnipeCutBps,
  antiSnipeKeptBps,
  clockText,
  cutLabel,
  fallLabel,
  fallMoments,
  feeShareEth,
  holderBpsAfterKey,
  holderBpsAt,
  keptLabel,
  stances,
} from "../src/lib/chimi/launch-rules.ts";

const total = (s: { creatorBps: number; platformBps: number; ownBurnBps: number; chimiBurnBps: number; holdersBps: number; coinHoldersBps: number }) =>
  s.creatorBps + s.platformBps + s.ownBurnBps + s.chimiBurnBps + s.holdersBps + s.coinHoldersBps;

test("the holders' share comes out of the creator's side only", () => {
  assert.deepEqual(launchShares(true, 2_500), { creatorBps: 4_500, platformBps: 1_500, ownBurnBps: 1_000, chimiBurnBps: 500, holdersBps: 0, coinHoldersBps: 2_500 });
  assert.deepEqual(launchShares(false, 2_500), { creatorBps: 5_500, platformBps: 1_500, ownBurnBps: 0, chimiBurnBps: 500, holdersBps: 0, coinHoldersBps: 2_500 });
  // What the old two boxes gave.
  assert.equal(launchShares(true, 1_000).creatorBps, 6_000);
  assert.equal(launchShares(false, 0).creatorBps, 8_000);
});

test("holders can have the creator's whole side and no more", () => {
  assert.equal(maxHolderBps(true), 7_000);
  assert.equal(maxHolderBps(false), 8_000);
  assert.equal(launchShares(true, 7_000).creatorBps, 0);
  assert.equal(launchShares(false, 8_000).creatorBps, 0);
  assert.equal(launchShares(true, 9_999).coinHoldersBps, 7_000);
  assert.equal(clampHolderBps(-5, true), 0);
  assert.equal(clampHolderBps(Number.NaN, true), 0);
  assert.equal(clampHolderBps(7_500, false), 7_500);
  assert.equal(clampHolderBps(7_500, true), 7_000);
});

test("every split adds up to the whole fee, with the platform at 15% and the CHIMI burn at 5%", () => {
  for (const burn of [true, false]) {
    for (let bps = 0; bps <= maxHolderBps(burn); bps += 100) {
      const s = launchShares(burn, bps);
      assert.equal(total(s), 10_000);
      assert.equal(s.platformBps, 1_500);
      assert.equal(s.chimiBurnBps, 500);
      assert.ok(s.creatorBps >= 0);
    }
  }
});

test("a lock read back shows the share the creator chose, for every whole percent", () => {
  const REWARDS = "0x" + "a".repeat(40);
  const BURNER = "0x" + "b".repeat(40);
  for (const burn of [true, false]) {
    for (let bps = 100; bps <= maxHolderBps(burn); bps += 100) {
      const want = launchShares(burn, bps);
      const leg = want.coinHoldersBps + want.ownBurnBps;
      // What ChimiPadV5 writes: the burn's part of the leg, to the nearest basis point.
      const burnBps = Math.floor((want.ownBurnBps * 10_000 + Math.floor(leg / 2)) / leg);
      const read = splitFromLock({ creatorBps: want.creatorBps, stakerWallet: BURNER, stakerBps: 500, backingWallet: REWARDS, backingBps: leg }, 20_000, {
        rewards: { address: REWARDS, burnBps },
      });
      assert.deepEqual({ ...read, fee: undefined }, { ...want, fee: undefined }, `${bps} bps, burn ${burn}`);
    }
  }
});

test("the four ready splits", () => {
  assert.deepEqual(
    stances(true).map((s) => [s.id, s.holderBps]),
    [
      ["mine", 0],
      ["classic", 1_000],
      ["even", 3_500],
      ["theirs", 7_000],
    ],
  );
  assert.deepEqual(
    stances(false).map((s) => s.holderBps),
    [0, 1_000, 4_000, 8_000],
  );
});

test("the bar: a pointer sets whole percents and can't pass the creator's side", () => {
  assert.equal(holderBpsAt(0, 400, true), 0);
  assert.equal(holderBpsAt(100, 400, true), 2_500);
  assert.equal(holderBpsAt(101, 400, true), 2_500);
  assert.equal(holderBpsAt(280, 400, true), 7_000);
  assert.equal(holderBpsAt(400, 400, true), 7_000);
  assert.equal(holderBpsAt(400, 400, false), 8_000);
  assert.equal(holderBpsAt(-30, 400, true), 0);
  assert.equal(holderBpsAt(50, 0, true), 0);
});

test("the bar's keys: arrows a percent, page keys ten, Home and End the ends", () => {
  assert.equal(holderBpsAfterKey("ArrowRight", 1_000, true), 1_100);
  assert.equal(holderBpsAfterKey("ArrowLeft", 1_000, true), 900);
  assert.equal(holderBpsAfterKey("ArrowLeft", 0, true), 0);
  assert.equal(holderBpsAfterKey("PageUp", 6_500, true), 7_000);
  assert.equal(holderBpsAfterKey("PageDown", 500, true), 0);
  assert.equal(holderBpsAfterKey("Home", 4_000, true), 0);
  assert.equal(holderBpsAfterKey("End", 4_000, false), 8_000);
  assert.equal(holderBpsAfterKey("a", 4_000, true), null);
  assert.equal(holderBpsAfterKey("Tab", 4_000, true), null);
});

test("fees in ETH for the ledger", () => {
  // 100 ETH of buys through a 2% pool is 2 ETH of fees.
  assert.equal(feeShareEth(100, 20_000, 10_000), 2);
  assert.equal(feeShareEth(100, 20_000, 2_500), 0.5);
  assert.equal(feeShareEth(100, 10_000, 1_500), 0.15);
});

test("anti-snipe: the coin's own sum", () => {
  // The same numbers as contracts/test/ChimiLaunchOptions.t.sol.
  assert.equal(antiSnipeCutBps(0, 600), 9_900);
  assert.equal(antiSnipeCutBps(150, 600), 7_425);
  assert.equal(antiSnipeCutBps(300, 600), 4_950);
  assert.equal(antiSnipeCutBps(599, 600), 16);
  assert.equal(antiSnipeCutBps(600, 600), 0);
  assert.equal(antiSnipeCutBps(10_000, 600), 0);
  assert.equal(antiSnipeCutBps(0, 0), 0);
  assert.equal(antiSnipeCutBps(-1, 600), 0);
  assert.equal(antiSnipeKeptBps(0, 600), 100);
  assert.equal(antiSnipeKeptBps(600, 600), 10_000);
});

test("anti-snipe: the cut only ever falls", () => {
  for (const d of ANTI_SNIPE_STOPS) {
    let last = Number.POSITIVE_INFINITY;
    for (let t = 0; t <= d; t++) {
      const cut = antiSnipeCutBps(t, d);
      assert.ok(cut <= last);
      last = cut;
    }
    if (d > 0) assert.equal(last, 0);
  }
});

test("anti-snipe: where a coin's fall stands", () => {
  assert.deepEqual(antiSnipeAt(1_000, 60, 1_000), { on: true, cutBps: 9_900, keptBps: 100, left: 60 });
  assert.deepEqual(antiSnipeAt(1_000, 60, 1_030.7), { on: true, cutBps: 4_950, keptBps: 5_050, left: 30 });
  assert.deepEqual(antiSnipeAt(1_000, 60, 1_060), { on: false, cutBps: 0, keptBps: 10_000, left: 0 });
  // A clock a little behind the chain's never reads as more than the whole fall.
  assert.deepEqual(antiSnipeAt(1_000, 60, 990), { on: true, cutBps: 9_900, keptBps: 100, left: 60 });
  // Not started, or a coin without one.
  assert.equal(antiSnipeAt(0, 60, 5_000).on, false);
  assert.equal(antiSnipeAt(1_000, 0, 1_000).on, false);
});

test("anti-snipe: what a buy keeps", () => {
  assert.equal(afterCut(1_000_000n, 9_900), 10_000n);
  assert.equal(afterCut(1_000_000n, 4_950), 505_000n);
  assert.equal(afterCut(1_000_000n, 0), 1_000_000n);
  // Rounded the coin's way: the cut is rounded down, so the buyer gets the odd unit.
  assert.equal(afterCut(101n, 9_900), 2n);
});

test("anti-snipe: five moments for the preview", () => {
  assert.deepEqual(fallMoments(60), [
    { at: 0, keptBps: 100 },
    { at: 15, keptBps: 2_575 },
    { at: 30, keptBps: 5_050 },
    { at: 45, keptBps: 7_525 },
    { at: 60, keptBps: 10_000 },
  ]);
  assert.deepEqual(fallMoments(0), []);
  assert.equal(fallMoments(10).at(-1)?.keptBps, 10_000);
});

test("labels", () => {
  assert.equal(fallLabel(0), "Off");
  assert.equal(fallLabel(10), "10 sec");
  assert.equal(fallLabel(10, true), "10s");
  assert.equal(fallLabel(60), "1 min");
  assert.equal(fallLabel(1_800, true), "30m");
  assert.equal(fallLabel(150), "2.5 min");
  assert.equal(clockText(42), "0:42");
  assert.equal(clockText(725), "12:05");
  assert.equal(clockText(0), "0:00");
  assert.equal(clockText(-4), "0:00");
  assert.equal(keptLabel(100), "1%");
  assert.equal(keptLabel(150), "1.5%");
  assert.equal(keptLabel(2_575), "25%");
  assert.equal(keptLabel(10_000), "100%");
  // The burned part always reads as the rest of 100%.
  assert.equal(cutLabel(100), "99%");
  assert.equal(cutLabel(628), "93.7%");
  assert.equal(cutLabel(2_575), "75%");
  assert.equal(cutLabel(10_000), "0%");
});
