import assert from "node:assert/strict";
import { test } from "node:test";
import { byNumber, poolApr, tradedEth } from "../src/lib/chimi/pool-rules.ts";

const ETH = 10n ** 18n;
const trade = (tx: string, time: number, eth: bigint, index = 0) => ({ tx, index, time, ethAmount: eth * ETH });

test("adds up what traded since a time, from both copies, each trade once", () => {
  const month = [trade("0xa", 100, 1n), trade("0xb", 200, 2n), trade("0xc", 300, 4n)];
  // The node's copy overlaps the explorer's and has one it hadn't listed yet.
  const day = [trade("0xc", 300, 4n), trade("0xd", 400, 8n)];
  assert.equal(tradedEth(0, month, day), 15);
  assert.equal(tradedEth(200, month, day), 14);
  assert.equal(tradedEth(200, undefined, day), 12);
  assert.equal(tradedEth(0, null, undefined), 0);
});

test("two swaps in one transaction both count", () => {
  assert.equal(tradedEth(0, [trade("0xa", 1, 1n, 0), trade("0xa", 1, 2n, 1)]), 3);
});

test("a trade in both copies is dated by the first, the explorer's, whose times are exact", () => {
  assert.equal(tradedEth(100, [trade("0xa", 99, 5n)], [trade("0xa", 101, 5n)]), 0);
});

test("a year of the last day's fees over what the pool holds", () => {
  // 10 ETH a day at 1% is 0.1 ETH, 36.5 a year, on 100 ETH.
  assert.ok(Math.abs(poolApr(10, 100, 10_000)! - 36.5) < 1e-9);
  assert.equal(poolApr(0, 100, 10_000), 0);
  assert.equal(poolApr(10, 0, 10_000), undefined);
});

test("rows with no number yet go last in both directions, the biggest pool first among them", () => {
  const rows = [
    { id: "wait-small", vol: undefined, tvl: 1 },
    { id: "low", vol: 1, tvl: 5 },
    { id: "wait-big", vol: undefined, tvl: 9 },
    { id: "high", vol: 7, tvl: 2 },
    { id: "blank", vol: undefined, tvl: undefined },
    { id: "low-big", vol: 1, tvl: 6 },
  ];
  const order = (desc: boolean) => [...rows].sort(byNumber((r) => r.vol, desc, (r) => r.tvl)).map((r) => r.id);
  assert.deepEqual(order(true), ["high", "low-big", "low", "wait-big", "wait-small", "blank"]);
  assert.deepEqual(order(false), ["low-big", "low", "high", "wait-big", "wait-small", "blank"]);
});
