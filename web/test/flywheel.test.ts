import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DAY_LIMIT,
  DUST,
  MIN_HOLD,
  RUN_SHARE,
  addSpent,
  averageBalances,
  averageCoinsPerEth,
  batches,
  burnOrder,
  coinsPerEth,
  dryRunAgrees,
  eligible,
  ethDepth,
  isContractCode,
  nextRunMs,
  nextSweepMs,
  periodBounds,
  periodDate,
  periodOf,
  planBurn,
  shareOut,
  spentOn,
  stillToDo,
  type BurnCheck,
  type ChimiTransfer,
  type SwapLog,
} from "../src/lib/chimi/flywheel-rules.ts";

const A = "0x" + "a".repeat(40);
const B = "0x" + "b".repeat(40);
const C = "0x" + "c".repeat(40);
const POOL = "0x" + "9".repeat(40);
const ZERO = "0x" + "0".repeat(40);
const E = 10n ** 18n;

const START = 1_800_000_000;
const END = START + 86_400;
let n = 0;
const move = (from: string, to: string, chimi: bigint, time: number): ChimiTransfer => ({ from, to, value: chimi * E, time, block: BigInt(time), index: n++ });

test("a KST day runs from 15:00 UTC to 15:00 UTC", () => {
  const p = periodOf(Date.UTC(2026, 10, 19, 14, 59, 59) / 1000);
  assert.equal(periodDate(p), "2026-11-19");
  assert.equal(periodOf(Date.UTC(2026, 10, 19, 15, 0, 0) / 1000), p + 1);
  const { start, end } = periodBounds(p);
  assert.equal(new Date(start * 1000).toISOString(), "2026-11-18T15:00:00.000Z");
  assert.equal(end - start, 86_400);
});

test("a wallet that held all day averages what it held", () => {
  const avg = averageBalances(new Map([[A, 50_000n * E]]), [], START, END);
  assert.equal(avg.get(A), 50_000n * E);
});

test("buying halfway through the day counts half", () => {
  const mid = START + 43_200;
  const avg = averageBalances(new Map([[A, 20_000n * E]]), [move(POOL, A, 20_000n, mid)], START, END);
  assert.equal(avg.get(A), 10_000n * E);
});

test("buying just before the day ends and selling after earns next to nothing", () => {
  const transfers = [move(POOL, A, 1_000_000n, END - 60), move(A, POOL, 1_000_000n, END + 60)];
  const avg = averageBalances(new Map([[A, 0n]]), transfers, START, END);
  // a million CHIMI for one minute of the day is about 694 CHIMI on average
  assert.ok((avg.get(A) ?? 0n) < 700n * E);
  assert.equal(eligible(avg, new Set()).size, 0);
});

test("transfers after the day are undone to find the day's balances", () => {
  // A held 30k all day and sold 10k to B the next morning
  const avg = averageBalances(new Map([[A, 20_000n * E], [B, 10_000n * E]]), [move(A, B, 10_000n, END + 3_600)], START, END);
  assert.equal(avg.get(A), 30_000n * E);
  assert.equal(avg.has(B), false, "B held nothing during the day");
});

test("several moves in a day average by the seconds each balance was held", () => {
  const q = 21_600; // a quarter of a day
  const transfers = [move(POOL, A, 40_000n, START + q), move(A, C, 40_000n, START + 3 * q), move(POOL, B, 8_000n, START + 2 * q)];
  const avg = averageBalances(new Map([[C, 40_000n * E], [B, 8_000n * E]]), transfers, START, END);
  assert.equal(avg.get(A), 20_000n * E, "40k for half the day");
  assert.equal(avg.get(C), 10_000n * E, "40k for the last quarter");
  assert.equal(avg.get(B), 4_000n * E);
});

test("mints from the zero address aren't counted as anyone's balance", () => {
  const avg = averageBalances(new Map([[A, 10_000n * E]]), [move(ZERO, A, 10_000n, START - 10)], START, END);
  assert.equal(avg.get(A), 10_000n * E);
  assert.equal(avg.has(ZERO), false);
});

test("only wallets at or over 10,000 on average, and not excluded, are paid", () => {
  const avg = new Map([[A, MIN_HOLD], [B, MIN_HOLD - 1n], [POOL, 900_000n * E]]);
  const out = eligible(avg, new Set([POOL]));
  assert.deepEqual([...out.keys()], [A]);
});

test("the pot is shared by weight, rounded down, never more than the pot", () => {
  const out = shareOut(1_000_000n, new Map([[A, 2n], [B, 1n]]), 1n);
  assert.deepEqual(out, [
    { wallet: A, amount: 666_666n },
    { wallet: B, amount: 333_333n },
  ]);
  assert.ok(out.reduce((s, p) => s + p.amount, 0n) <= 1_000_000n);
});

test("dust payouts are left for another day, and an empty pot pays nobody", () => {
  const out = shareOut(DUST * 10n, new Map([[A, 1_000n], [B, 1n]]));
  assert.deepEqual(out.map((p) => p.wallet), [A]);
  assert.deepEqual(shareOut(0n, new Map([[A, 1n]])), []);
  assert.deepEqual(shareOut(10n ** 18n, new Map()), []);
});

test("equal shares come out in address order, so batches never shuffle", () => {
  const out = shareOut(10n ** 18n, new Map([[C, 1n], [A, 1n], [B, 1n]]));
  assert.deepEqual(out.map((p) => p.wallet), [A, B, C]);
});

test("payouts go out in batches", () => {
  assert.deepEqual(batches([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(batches([], 2), []);
});

test("a contract is excluded but a wallet with an EIP-7702 delegation is not", () => {
  assert.equal(isContractCode("0x"), false);
  assert.equal(isContractCode(undefined), false);
  assert.equal(isContractCode("0xef0100" + "1".repeat(40)), false);
  assert.equal(isContractCode("0x6080604052"), true);
});

/* ---- The daily burns: a fair price, a small buy, a daily limit ---- */

const Q96 = 2n ** 96n;
/** A pool with 1.18 ETH and about a billion coins of liquidity: a coin at its opening price. */
const LOCKED = 33n * 10n ** 21n;
const sqrt = (n: bigint) => {
  let x = n;
  for (let y = (x + 1n) / 2n; y < x; y = (x + n / x) / 2n) x = y;
  return x;
};
/** The sqrt price at which one ETH buys `coins` whole coins. */
const priceAt = (coins: bigint, wethIs0: boolean) => (wethIs0 ? sqrt(coins * Q96 * Q96) : sqrt((Q96 * Q96) / coins));
/** The log of a swap that moved the price from one to another in a pool with `liquidity`. */
function swapTo(block: bigint, from: bigint, to: bigint, wethIs0: boolean, liquidity = LOCKED): SwapLog {
  const amount0 = (liquidity * Q96) / to - (liquidity * Q96) / from;
  const amount1 = (liquidity * (to - from)) / Q96;
  return { block, index: 0, amount0, amount1, sqrtPriceX96: to, liquidity };
}
const near = (a: bigint, b: bigint, bps = 1n) => {
  const gap = a > b ? a - b : b - a;
  assert.ok(gap * 10_000n <= b * bps, `${a} is not near ${b}`);
};
const TO = 100_000n;
const FROM = TO - 9_000n;

for (const wethIs0 of [true, false]) {
  const side = wethIs0 ? "ETH first" : "coin first";
  const at = (coins: bigint) => priceAt(coins, wethIs0);
  const average = (swaps: SwapLog[], now: bigint, locked = LOCKED) => averageCoinsPerEth(swaps, { from: FROM, to: TO, now, wethIs0, locked });

  test(`with no recent swaps the current price is the average (${side})`, () => {
    near(average([], at(800_000_000n)), 800_000_000n * E);
  });

  test(`each price counts for as long as it stood (${side})`, () => {
    const a = at(800_000_000n);
    const b = at(400_000_000n);
    // 800M coins an ETH for two thirds of the time, then 400M
    near(average([swapTo(TO - 3_000n, a, b, wethIs0)], b), (E * 2_000_000_000n) / 3n);
    // The order the logs come in doesn't matter.
    const back = swapTo(TO - 1_000n, b, a, wethIs0);
    near(average([back, swapTo(TO - 3_000n, a, b, wethIs0)], a), average([swapTo(TO - 3_000n, a, b, wethIs0), back], a), 0n);
  });

  test(`one push in a quiet pool isn't taken for its usual price (${side})`, () => {
    const usual = at(800_000_000n);
    const pushed = at(700_000_000n);
    const avg = average([swapTo(TO - 5n, usual, pushed, wethIs0)], pushed);
    near(avg, 800_000_000n * E, 3n);
    // Nor when the one who pushes adds liquidity for a moment, so the log makes the push look small.
    const hidden = { ...swapTo(TO - 5n, usual, pushed, wethIs0), liquidity: LOCKED * 1_000n };
    near(average([hidden], pushed), avg, 0n);
    const plan = planBurn({ ...fair, now: coinsPerEth(pushed, wethIs0), average: avg });
    assert.ok("skipped" in plan && /^the price is 14\.\d\d% above/.test(plan.skipped), JSON.stringify(plan));
  });

  test(`a minute at a sky-high price hardly moves the average (${side})`, () => {
    const usual = at(800_000_000n);
    const sky = at(8_000_000n);
    near(average([swapTo(TO - 600n, usual, sky, wethIs0), swapTo(TO - 540n, sky, usual, wethIs0)], usual), 800_000_000n * E, 70n);
  });

  test(`a sale only says the price was higher before it (${side})`, () => {
    const low = at(900_000_000n);
    near(average([swapTo(TO - 5n, at(800_000_000n), low, wethIs0)], low), 900_000_000n * E);
  });

  test(`a run's share of the pool moves its price about 1% (${side})`, () => {
    const before = at(800_000_000n);
    const spend = ethDepth(before, LOCKED, wethIs0) / RUN_SHARE;
    const after = wethIs0 ? (LOCKED * Q96 * before) / (LOCKED * Q96 + spend * before) : before + (spend * Q96) / LOCKED;
    const moved = Number((coinsPerEth(before, wethIs0) * 1_000_000n) / coinsPerEth(after, wethIs0)) / 1_000_000;
    assert.ok(moved > 1.0099 && moved < 1.0101, String(moved));
  });
}

const fair: BurnCheck = { waiting: E / 100n, now: 800_000_000n * E, average: 800_000_000n * E, depth: 100n * E, thisRun: 0n, today: 0n };

test("a burn waits only when the price is more than 2% above its average", () => {
  assert.deepEqual(planBurn(fair), { amountIn: E / 100n });
  assert.deepEqual(planBurn({ ...fair, average: 816_000_000n * E }), { amountIn: E / 100n });
  assert.deepEqual(planBurn({ ...fair, average: 840_000_000n * E }), { skipped: "the price is 5.00% above its recent average" });
  assert.deepEqual(planBurn({ ...fair, average: 400_000_000n * E }), { amountIn: E / 100n }, "a price that has fallen is a good time to buy");
});

test("a burn spends what waits, the run's share or what is left of the day, whichever is least", () => {
  assert.deepEqual(planBurn({ ...fair, waiting: 10n * E, depth: 2n * E }), { amountIn: E / 100n });
  assert.deepEqual(planBurn({ ...fair, waiting: 10n * E, depth: 2n * E, thisRun: E / 250n }), { amountIn: E / 100n - E / 250n });
  assert.deepEqual(planBurn({ ...fair, waiting: 10n * E, depth: 1_000n * E }), { amountIn: DAY_LIMIT });
  assert.deepEqual(planBurn({ ...fair, waiting: 10n * E, depth: 1_000n * E, today: E / 5n }), { amountIn: DAY_LIMIT - E / 5n });
});

test("a burn that would be next to nothing waits, and says why", () => {
  assert.match(JSON.stringify(planBurn({ ...fair, waiting: 5n })), /under the minimum/);
  assert.match(JSON.stringify(planBurn({ ...fair, today: DAY_LIMIT })), /today's limit/);
  assert.match(JSON.stringify(planBurn({ ...fair, thisRun: E / 2n })), /this run's share/);
  assert.match(JSON.stringify(planBurn({ ...fair, depth: 0n })), /this run's share/);
  assert.match(JSON.stringify(planBurn({ ...fair, now: 0n })), /no price/);
});

test("a dry run must get what the price promises, after the fee", () => {
  const promised = (800_000_000n * E * 98n) / 10_000n; // 0.01 ETH, less a 2% fee
  assert.equal(dryRunAgrees(E / 100n, promised, 800_000_000n * E, 20_000), true);
  assert.equal(dryRunAgrees(E / 100n, (promised * 99n) / 100n, 800_000_000n * E, 20_000), true, "the buy's own move");
  assert.equal(dryRunAgrees(E / 100n, (promised * 97n) / 100n, 800_000_000n * E, 20_000), false);
});

test("a day's spending adds up per coin and starts over the next day", () => {
  let doc = addSpent(null, 20_000, A.toUpperCase().replace("0X", "0x"), 5n);
  doc = addSpent(doc, 20_000, A, 7n);
  doc = addSpent(doc, 20_000, B, 1n);
  assert.equal(spentOn(doc, 20_000, A), 12n);
  assert.equal(spentOn(doc, 20_000, B), 1n);
  assert.equal(spentOn(addSpent(doc, 20_000, A, -7n), 20_000, A), 5n, "a buy that never went out");
  assert.equal(spentOn(doc, 20_001, A), 0n);
  assert.deepEqual(addSpent(doc, 20_001, C, 3n), { day: 20_001, wei: { [C]: "3" } });
  assert.equal(spentOn(null, 20_000, A), 0n);
});

test("the keeper runs ten past every hour, and sweeps on the first run after midnight in Seoul", () => {
  const at = (iso: string) => Date.parse(iso);
  assert.equal(nextRunMs(at("2026-12-01T14:09:59Z")), at("2026-12-01T14:10:00Z"));
  assert.equal(nextRunMs(at("2026-12-01T14:10:00Z")), at("2026-12-01T15:10:00Z"));
  assert.equal(nextRunMs(at("2026-12-01T23:30:00Z")), at("2026-12-02T00:10:00Z"));
  assert.equal(nextSweepMs(at("2026-12-01T14:59:00Z")), at("2026-12-01T15:10:00Z"));
  assert.equal(nextSweepMs(at("2026-12-01T15:05:00Z")), at("2026-12-01T15:10:00Z"), "past midnight, but the sweep is still to come");
  assert.equal(nextSweepMs(at("2026-12-01T15:10:00Z")), at("2026-12-02T15:10:00Z"));
  for (let t = at("2026-12-01T00:00:00Z"); t < at("2026-12-03T00:00:00Z"); t += 7 * 60_000) assert.ok(nextRunMs(t) > t && nextSweepMs(t) >= nextRunMs(t));
});

test("the day's work is done once, and a step that failed is still to do on the next run", () => {
  assert.deepEqual([...stillToDo(undefined, 20_000)], ["sweep", "shares", "payout", "hooks"]);
  assert.deepEqual([...stillToDo({ day: 20_000, done: ["sweep", "payout", "hooks"] }, 20_000)], ["shares"]);
  assert.deepEqual([...stillToDo({ day: 20_000, done: ["sweep", "shares", "payout", "hooks"] }, 20_000)], []);
  assert.deepEqual([...stillToDo({ day: 19_999, done: ["sweep", "shares", "payout", "hooks"] }, 20_000)], ["sweep", "shares", "payout", "hooks"], "a new day");
  assert.deepEqual([...stillToDo({ day: 20_000, done: ["sweep", "shares", "payout"] }, 20_000)], ["hooks"], "a day kept before hook coins had a step");
});

test("coins take turns when there are more burners than a run can do", () => {
  const due = Array.from({ length: 40 }, (_, i) => ({ coin: `0xC${i}`, pending: BigInt(1_000 - i) }));
  const turns: Record<string, number> = {};
  const seen: string[][] = [];
  for (let run = 1; run <= 6; run++) {
    // The first two never get to burn (their price has jumped): they stay at the front without taking a turn.
    const burned = burnOrder(due, turns).filter((c) => c.coin !== "0xC0" && c.coin !== "0xC1").slice(0, 15);
    seen.push(burned.map((c) => c.coin));
    for (const c of burned) turns[c.coin.toLowerCase()] = run;
  }
  assert.equal(seen[0]![0], "0xC2", "the fullest first");
  assert.equal(new Set(seen.slice(0, 3).flat()).size, 38, "all of them within three runs");
  const count = (coin: string) => seen.flat().filter((c) => c === coin).length;
  for (const { coin } of due.slice(2)) assert.ok(count(coin) >= 2 && count(coin) <= 3, `${coin} burned ${count(coin)} times in six runs`);
});
