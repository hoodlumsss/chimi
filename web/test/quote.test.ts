// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { FRESH_MS, atSpot, carried, floorAtPress, impactLevel, impactText, isFresh, minimumOut, priceImpact } from "../src/lib/chimi/quote-rules.ts";

const ETH = 10n ** 18n;
/** 0.00001 ETH a coin. */
const PRICE = 10n ** 13n;
const FEE = 10_000; // 1%

test("the price on the screen says what an amount would fetch with no fee and no movement", () => {
  assert.equal(atSpot(ETH, PRICE, true), 100_000n * ETH, "1 ETH buys 100,000 coins");
  assert.equal(atSpot(100_000n * ETH, PRICE, false), ETH, "and 100,000 coins sell for 1 ETH");
  assert.equal(atSpot(0n, PRICE, true), 0n);
  assert.equal(atSpot(ETH, 0n, true), 0n);
});

test("price impact is what the trade loses to its own weight, beyond the pool's fee", () => {
  const ideal = 100_000n * ETH;
  const afterFee = (ideal * 99n) / 100n;
  assert.equal(priceImpact(ETH, afterFee, PRICE, true, FEE), 0, "paying only the fee is no impact");
  assert.equal(priceImpact(ETH, afterFee + 5n, PRICE, true, FEE), 0, "never negative");
  const impact = priceImpact(ETH, (afterFee * 95n) / 100n, PRICE, true, FEE);
  assert.ok(Math.abs(impact - 0.05) < 1e-6);
  // The same on the way out.
  const sold = priceImpact(100_000n * ETH, (((ETH * 99n) / 100n) * 80n) / 100n, PRICE, false, FEE);
  assert.ok(Math.abs(sold - 0.2) < 1e-6);
  assert.equal(priceImpact(ETH, 0n, PRICE, true, FEE), 0, "nothing to compare");
});

test("the floor is the quote less the slippage allowed", () => {
  assert.equal(minimumOut(1_000_000n, 200), 980_000n);
  assert.equal(minimumOut(1_000_000n, 0), 1_000_000n);
  assert.equal(minimumOut(0n, 500), 0n);
});

test("impact is said plainly, and louder as it grows", () => {
  assert.deepEqual([impactLevel(0), impactLevel(0.0099), impactLevel(0.01), impactLevel(0.0499), impactLevel(0.05), impactLevel(0.4)], ["fine", "fine", "caution", "caution", "warning", "warning"]);
  assert.deepEqual([impactText(0), impactText(0.00004), impactText(0.0042), impactText(0.0123), impactText(0.25)], ["0%", "<0.01%", "0.42%", "1.2%", "25%"]);
});

test("a quote stands for a few seconds", () => {
  const at = 1_700_000_000_000;
  assert.equal(isFresh(at, at), true);
  assert.equal(isFresh(at, at + FRESH_MS), true);
  assert.equal(isFresh(at, at + FRESH_MS + 1), false);
  assert.equal(isFresh(at, at + 13_000), false, "the tab was hidden");
  assert.equal(isFresh(at, at - 1_000), false, "a clock set back says nothing");
  assert.equal(isFresh(0, at), false, "never read");
});

test("the minimum comes from what the pool pays at the press", () => {
  assert.equal(floorAtPress(ETH, 200), (98n * ETH) / 100n, "nothing exact was on the page");
  // The price ran up while the page showed the old number: the floor follows it, or a bot could keep the difference.
  assert.equal(floorAtPress(4n * ETH, 200, minimumOut(ETH, 200)), (392n * ETH) / 100n);
  // It slipped, but less than the person allowed: still what they pressed for.
  assert.equal(floorAtPress((99n * ETH) / 100n, 200, minimumOut(ETH, 200)), minimumOut((99n * ETH) / 100n, 200));
});

test("a payout under the minimum on the page is shown first, not sent", () => {
  assert.equal(floorAtPress((97n * ETH) / 100n, 200, minimumOut(ETH, 200)), undefined);
  assert.equal(floorAtPress((97n * ETH) / 100n, 500, minimumOut(ETH, 500)), minimumOut((97n * ETH) / 100n, 500), "5% allows it");
});

/** What a pool with this much of each side pays, after its fee: the trade moves the price against itself. */
const pays = (amountIn: bigint, reserveIn: bigint, reserveOut: bigint) => {
  const afterFee = (amountIn * BigInt(1_000_000 - FEE)) / 1_000_000n;
  return (reserveOut * afterFee) / (reserveIn + afterFee);
};
/** What its price alone promises, less the fee. */
const promises = (amountIn: bigint, reserveIn: bigint, reserveOut: bigint) => (((amountIn * reserveOut) / reserveIn) * BigInt(1_000_000 - FEE)) / 1_000_000n;

test("an old quote is carried to the price now with the trade's own weight still in it", () => {
  const amount = 6n * ETH;
  const [eth, coins] = [100n * ETH, 1_000_000n * ETH];
  const shown = pays(amount, eth, coins);
  const then = promises(amount, eth, coins);
  assert.ok((shown * 1000n) / then < 945n, "the trade weighs more than 5% on this pool");
  assert.equal(carried(shown, then, then), shown, "the price didn't move");
  assert.equal(carried(shown, 0n, then), undefined, "nothing to carry it by");

  // The estimate alone would ask for more than the pool pays, so the trade could only fail.
  assert.ok(minimumOut(then, 200) > shown);
  for (const moved of [101n, 100n, 99n]) {
    // Buys and sells along x·y = k: 1% more ETH in the pool is 1% fewer coins, and the price 2% up.
    const [e, c] = [(eth * moved) / 100n, (coins * 100n) / moved];
    const now = carried(shown, then, promises(amount, e, c))!;
    assert.ok(minimumOut(now, 200) <= pays(amount, e, c), `${moved}: the pool pays the minimum`);
    assert.ok((now * 1000n) / pays(amount, e, c) >= 995n, `${moved}: and it is close`);
  }
  const worse = carried(shown, then, promises(amount, (eth * 102n) / 100n, (coins * 100n) / 102n))!;
  assert.equal(floorAtPress(worse, 200, minimumOut(shown, 200)), undefined, "down past the slippage: shown first, not sent");
  // Pressed again while the pool still can't be asked: carried from the new number and the new price, to the same place.
  const again = carried(worse, promises(amount, (eth * 102n) / 100n, (coins * 100n) / 102n), promises(amount, (eth * 102n) / 100n, (coins * 100n) / 102n));
  assert.equal(again, worse);
});
