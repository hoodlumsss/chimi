// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  depositMinimums,
  depositSide,
  formatTokenPrice,
  fullRange,
  pairAmount,
  parseTokenPrice,
  presetRange,
  priceMove,
  shortTokenPrice,
  sqrtPriceX96FromTick,
  takenAt,
  ticksFromTokenPrices,
  tokenPriceBounds,
  type TickRange,
} from "../src/lib/chimi/range.ts";

const ETH = 10n ** 18n;
const SLIPPAGE = 200; // 2%
/** The tick a coin at about 0.0000000012 ETH trades at, in a pool that lists the coin first or the ETH first. */
const TICK = 205_371;
const orders = [
  { name: "coin first", tokenIs0: true, sqrt: sqrtPriceX96FromTick(-TICK) },
  { name: "ETH first", tokenIs0: false, sqrt: sqrtPriceX96FromTick(TICK) },
];

/** `sqrt` after the price itself moves by `by` (1.02 is 2% up). */
const moved = (sqrt: bigint, by: number) => (sqrt * BigInt(Math.round(Math.sqrt(by) * 1e15))) / 10n ** 15n;

/** One ETH and the coins that go with it, as the form fills them in, in the pool's order. */
function deposit(range: TickRange, sqrt: bigint, tokenIs0: boolean) {
  const side = depositSide(sqrt, range, tokenIs0);
  const { ethAmount, tokenAmount } = pairAmount({ sqrtPriceX96: sqrt, range, tokenIs0, amount: side === "token" ? 10n ** 9n * ETH : ETH, edited: side === "token" ? "token" : "eth" });
  return tokenIs0 ? { amount0: tokenAmount, amount1: ethAmount } : { amount0: ethAmount, amount1: tokenAmount };
}

/** What the position manager would do with it at a price: take it, or refuse it for going under a minimum. */
function lands(at: bigint, range: TickRange, amounts: { amount0: bigint; amount1: bigint }, min: { amount0Min: bigint; amount1Min: bigint }) {
  const took = takenAt(at, range, amounts.amount0, amounts.amount1);
  return took.liquidity > 0n && took.amount0 >= min.amount0Min && took.amount1 >= min.amount1Min;
}

/** The share of a deposit's worth that is gone when it lands at a pushed price and the price then goes back to the real one. */
function lost(at: bigint, real: bigint, range: TickRange, amounts: { amount0: bigint; amount1: bigint }) {
  const root = (sqrt: bigint) => Number(sqrt) / 2 ** 96;
  const took = takenAt(at, range, amounts.amount0, amounts.amount1);
  const price = root(real) ** 2;
  const inside = Math.min(Math.max(root(real), root(sqrtPriceX96FromTick(range.tickLower))), root(sqrtPriceX96FromTick(range.tickUpper)));
  const held0 = Number(took.liquidity) * (1 / inside - 1 / root(sqrtPriceX96FromTick(range.tickUpper)));
  const held1 = Number(took.liquidity) * (inside - root(sqrtPriceX96FromTick(range.tickLower)));
  const worth = (amount0: number, amount1: number) => amount0 * price + amount1;
  const before = worth(Number(amounts.amount0), Number(amounts.amount1));
  const after = worth(Number(amounts.amount0 - took.amount0) + held0, Number(amounts.amount1 - took.amount1) + held1);
  return 1 - after / before;
}

for (const { name, tokenIs0, sqrt } of orders) {
  const s = 400;
  const ranges: [string, TickRange][] = [
    ["the narrowest range", presetRange("tight", sqrt, tokenIs0, s)],
    ["a wide range", presetRange("wide", sqrt, tokenIs0, s)],
    ["the full range", fullRange(s)],
  ];

  for (const [label, range] of ranges) {
    test(`${name}, ${label}: a deposit lands while the price stays within the slippage`, () => {
      const amounts = deposit(range, sqrt, tokenIs0);
      const min = depositMinimums({ sqrtPriceX96: sqrt, range, ...amounts, slippageBps: SLIPPAGE })!;
      assert.ok(min.amount0Min > 0n || min.amount1Min > 0n, "something is always held to");
      for (const by of [1, 1.005, 1.01, 1.0199, 1 / 1.005, 1 / 1.01, 1 / 1.0199]) assert.ok(lands(moved(sqrt, by), range, amounts, min), `at ${by}`);
    });

    test(`${name}, ${label}: wherever someone pushes the price first, the person can't lose more than the slippage`, () => {
      const amounts = deposit(range, sqrt, tokenIs0);
      const min = depositMinimums({ sqrtPriceX96: sqrt, range, ...amounts, slippageBps: SLIPPAGE })!;
      let landed = 0;
      for (let by = 0.2; by < 5; by *= 1.01) {
        const at = moved(sqrt, by);
        if (!lands(at, range, amounts, min)) continue;
        landed++;
        assert.ok(lost(at, sqrt, range, amounts) < SLIPPAGE / 10_000, `pushed to ${by}: lost ${lost(at, sqrt, range, amounts)}`);
      }
      assert.ok(landed >= 4, "and it isn't by refusing everything");
      const none = { amount0Min: 0n, amount1Min: 0n };
      if (label !== "the narrowest range") assert.ok(lands(moved(sqrt, 4), range, amounts, none) && lost(moved(sqrt, 4), sqrt, range, amounts) > 0.05, "with no minimums it would land, and cost far more");
    });
  }

  test(`${name}: a flat percentage would refuse an ordinary deposit in a narrow range`, () => {
    const range = presetRange("tight", sqrt, tokenIs0, s);
    const amounts = deposit(range, sqrt, tokenIs0);
    const flat = { amount0Min: (amounts.amount0 * 98n) / 100n, amount1Min: (amounts.amount1 * 98n) / 100n };
    assert.equal(lands(moved(sqrt, 1.005), range, amounts, flat), false, "half a percent up is enough");
    assert.equal(lands(moved(sqrt, 1 / 1.005), range, amounts, flat), false, "or down");
  });

  test(`${name}: a range beside the price takes one token, and is held to all of it`, () => {
    for (const preset of ["lower", "upper"] as const) {
      const range = presetRange(preset, sqrt, tokenIs0, s);
      const amounts = deposit(range, sqrt, tokenIs0);
      const [inAmount, inMin, otherMin] = (() => {
        const min = depositMinimums({ sqrtPriceX96: sqrt, range, ...amounts, slippageBps: SLIPPAGE })!;
        return amounts.amount0 > 0n ? [amounts.amount0, min.amount0Min, min.amount1Min] : [amounts.amount1, min.amount1Min, min.amount0Min];
      })();
      assert.equal(otherMin, 0n);
      assert.ok(inMin > (inAmount * 999_998n) / 1_000_000n && inMin < inAmount, `${preset}: all of it but a millionth`);
      const min = depositMinimums({ sqrtPriceX96: sqrt, range, ...amounts, slippageBps: SLIPPAGE })!;
      assert.ok(lands(sqrt, range, amounts, min));
    }
  });
}

test("the least of each is what the price moving by the slippage each way would take, worked out by hand", () => {
  // Price 1, range 1/4 to 4 (square roots 1/2 and 2), one of each: liquidity 2, all of both at the middle.
  const Q96 = 2n ** 96n;
  const range = { tickLower: -13_863, tickUpper: 13_863 };
  const min = depositMinimums({ sqrtPriceX96: Q96, range, amount0: ETH, amount1: ETH, slippageBps: 500 })!;
  // At 1.05 (square root 1.0247) the second token limits it: liquidity 1 / (1.0247 - 0.5), and the first gives
  // liquidity x (1/1.0247 - 1/2). Down is the mirror image.
  const root = Math.sqrt(1.05);
  const expected = (1 / (root - 0.5)) * (1 / root - 0.5);
  assert.ok(Math.abs(Number(min.amount0Min) / 1e18 - expected) < 1e-4, `${min.amount0Min}`);
  assert.ok(Math.abs(Number(min.amount1Min) / 1e18 - expected) < 1e-4, `${min.amount1Min}`);
});

test("an amount too small to make any liquidity has no minimum to send", () => {
  const { sqrt } = orders[1]!;
  assert.equal(depositMinimums({ sqrtPriceX96: sqrt, range: fullRange(400), amount0: 0n, amount1: 0n, slippageBps: 200 }), undefined);
});

test("a price move reads the same up, down, and whichever token comes first", () => {
  const { sqrt } = orders[0]!;
  assert.equal(priceMove(sqrt, sqrt), 0);
  assert.ok(Math.abs(priceMove(sqrt, moved(sqrt, 1.03)) - 0.03) < 1e-9);
  assert.ok(Math.abs(priceMove(sqrt, moved(sqrt, 1 / 1.03)) - 0.03) < 1e-9);
  assert.equal(priceMove(0n, sqrt), Infinity, "no price to compare is never close enough");
});

test("the prices shown for a range lead back to that same range", () => {
  for (const spacing of [200, 400]) {
    for (const tokenIs0 of [true, false]) {
      for (let tick = 150_000; tick < 260_000; tick += 1_237) {
        for (const preset of ["tight", "wide", "lower", "upper"] as const) {
          const range = presetRange(preset, sqrtPriceX96FromTick(tokenIs0 ? -tick : tick), tokenIs0, spacing);
          const shown = tokenPriceBounds(range.tickLower, range.tickUpper, tokenIs0);
          const back = ticksFromTokenPrices(parseTokenPrice(formatTokenPrice(shown.min)), parseTokenPrice(formatTokenPrice(shown.max)), tokenIs0, spacing);
          assert.deepEqual(back, range, `${preset} at ${tick}, ${spacing}`);
        }
      }
    }
  }
});

test("a short price keeps four figures and names the size", () => {
  assert.equal(shortTokenPrice(189_338_516.501), "189.3M");
  assert.equal(shortTokenPrice(783_260_636.97), "783.3M");
  assert.equal(shortTokenPrice(352_000_000), "352M");
  assert.equal(shortTokenPrice(1_078_632_712.77), "1.079B");
  assert.equal(shortTokenPrice(12_345), "12.35K");
  assert.equal(shortTokenPrice(999.4), "999.4");
  assert.equal(shortTokenPrice(0.000123456), "0.0001235");
  assert.equal(shortTokenPrice(0), "");
  assert.equal(shortTokenPrice(Number.POSITIVE_INFINITY), "");
});

test("a short price rounds up into the next size instead of saying 1000 of the one below", () => {
  assert.equal(shortTokenPrice(999_960), "1M");
  assert.equal(shortTokenPrice(999_999_999), "1B");
  assert.equal(shortTokenPrice(999.96), "1K");
});

test("bands one step apart never get the same short price", () => {
  for (const spacing of [200, 400]) {
    for (const tokenIs0 of [true, false]) {
      for (let tick = -260_000; tick <= -120_000; tick += spacing * 7) {
        const here = tokenPriceBounds(tick, tick + spacing, tokenIs0);
        assert.notEqual(shortTokenPrice(here.min), shortTokenPrice(here.max), `tick ${tick}, spacing ${spacing}`);
      }
    }
  }
});
