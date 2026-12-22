// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { ASKS_A_STEP, blockTime, swapFacts } from "../src/server/blocks.ts";

const A = "0xAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

/** A node that counts what it is asked. Transaction 0xT<block>.<n> is in that block, and A sent them all. */
function node({ refuse = new Set<string>(), txs = 40 } = {}) {
  const asked: Record<string, number> = {};
  const note = (key: string) => {
    asked[key] = (asked[key] ?? 0) + 1;
    if (refuse.has(key)) throw new Error("rate limited");
  };
  const client = {
    getTransaction: async ({ hash }: { hash: string }) => {
      note(hash);
      return { hash, from: A };
    },
    getBlock: async ({ blockNumber, includeTransactions }: { blockNumber: bigint; includeTransactions?: boolean }) => {
      note(`${includeTransactions ? "whole" : "time"} ${blockNumber}`);
      return { timestamp: 1_000n + blockNumber, transactions: Array.from({ length: txs }, (_, n) => ({ hash: `0xT${blockNumber}.${n}`, from: A })) };
    },
  };
  return { client: client as unknown as Parameters<typeof swapFacts>[0], asked, refuse };
}
/** A swap in transaction `n` of its block. The node put the block's time in the log, as GIWA's does. */
const log = (block: number, n = 0, over: object = {}) => ({ blockNumber: BigInt(block), logIndex: n, transactionHash: `0xt${block}.${n}`, blockTimestamp: BigInt(5_000 + block), ...over });
const all = () => true;

test("each sender is asked for once, however many swaps and readers want it", async () => {
  const { client, asked } = node();
  const logs = [log(12), log(11, 4), log(11, 2), log(12, 0, { logIndex: 9 })];
  const [first, second] = await Promise.all([swapFacts(client, logs, all, 20), swapFacts(client, logs, all, 20)]);
  await swapFacts(client, logs, all, 20);
  assert.deepEqual(asked, { "0xt11.2": 1, "0xt11.4": 1, "0xt12.0": 1 });
  assert.deepEqual(first, second);
  assert.equal(first.to, 20);
  assert.deepEqual(first.swaps.map((s) => [Number(s.log.blockNumber), s.log.logIndex, s.time, s.sender]), [
    [11, 2, 5_011, A.toLowerCase()],
    [11, 4, 5_011, A.toLowerCase()],
    [12, 0, 5_012, A.toLowerCase()],
    [12, 9, 5_012, A.toLowerCase()],
  ]);
});

test("a block full of swaps is read whole, once", async () => {
  const { client, asked } = node();
  const logs = Array.from({ length: 30 }, (_, n) => log(21, n));
  const { swaps } = await swapFacts(client, logs, all, 25);
  await swapFacts(client, logs, all, 25);
  assert.deepEqual(asked, { "whole 21": 1 });
  assert.ok(swaps.length === 30 && swaps.every((s) => s.sender === A.toLowerCase()));
});

test("a swap whose sender doesn't matter costs nothing, or one read of its block's time", async () => {
  const { client, asked } = node();
  const { swaps } = await swapFacts(client, [log(31), log(32, 0, { blockTimestamp: null }), log(32, 1, { blockTimestamp: undefined })], () => false, 40);
  assert.deepEqual(asked, { "time 32": 1 });
  assert.deepEqual(swaps.map((s) => [s.time, s.sender]), [[5_031, undefined], [1_032, undefined], [1_032, undefined]]);
  assert.equal(await blockTime(client, 32), 1_032);
  assert.deepEqual(asked, { "time 32": 1 }, "and it is remembered");
});

test("a node that refuses part of a step still moves it on, up to the first swap without an answer", async () => {
  const { client, asked } = node({ refuse: new Set(["0xt73.0", "0xt75.0"]) });
  const logs = [log(71), log(72), log(73), log(74), log(75)];
  const { swaps, to } = await swapFacts(client, logs, all, 80);
  assert.deepEqual([swaps.map((s) => Number(s.log.blockNumber)), to], [[71, 72], 72]);
  // The next request starts after it. Now the very first swap has no answer, so there is nothing to move on with.
  await assert.rejects(swapFacts(client, logs.slice(2), all, 80), /rate limited/);
  assert.equal(asked["0xt74.0"], 1, "what was answered is remembered");
});

test("a backlog bigger than the node answers at once is worked through, a step at a time", async () => {
  // GIWA answers 64 in this window and refuses the rest until the next one.
  let left = 0;
  const client = {
    getTransaction: async ({ hash }: { hash: string }) => {
      if (left-- <= 0) throw new Error("over rate limit");
      return { hash, from: A };
    },
    getBlock: async () => {
      throw new Error("not asked for here");
    },
  } as unknown as Parameters<typeof swapFacts>[0];
  const logs = Array.from({ length: 200 }, (_, n) => log(2_000_000 + n));
  let through = 0;
  let counted = 0;
  let steps = 0;
  while (through < 3_000_000 && steps < 20) {
    left = 64;
    steps++;
    const { swaps, to } = await swapFacts(client, logs.filter((l) => l.blockNumber > BigInt(through)), all, 3_000_000);
    counted += swaps.length;
    through = to;
  }
  assert.deepEqual([counted, through, steps], [200, 3_000_000, 4]);
});

test("a step whose first swap gets no answer fails, and the next try only asks for what is missing", async () => {
  const { client, asked, refuse } = node({ refuse: new Set(["0xt41.0", "time 49"]) });
  await assert.rejects(swapFacts(client, [log(41), log(42)], all, 50), /rate limited/);
  assert.equal(await blockTime(client, 49), null);
  refuse.clear();
  assert.equal((await swapFacts(client, [log(41), log(42)], all, 50)).swaps.length, 2);
  assert.deepEqual(asked, { "0xt41.0": 2, "0xt42.0": 1, "time 49": 1 });
});

test("a block that comes back without a swap's transaction is an error, not a guess", async () => {
  const { client } = node({ txs: 10 });
  await assert.rejects(swapFacts(client, Array.from({ length: 12 }, (_, n) => log(61, n)), all, 70), /block 61 came back without 0xt61.10/);
});

test("a stretch with too much to ask stops early, with every swap up to there", async () => {
  const { client, asked } = node();
  const logs = Array.from({ length: ASKS_A_STEP + 5 }, (_, n) => log(1_000 + 2 * n));
  const { swaps, to } = await swapFacts(client, logs, all, 9_000);
  assert.equal(Object.keys(asked).length, ASKS_A_STEP);
  assert.equal(swaps.length, ASKS_A_STEP);
  assert.equal(to, 1_000 + 2 * ASKS_A_STEP - 1, "the block before the first swap that was left out");
  const rest = await swapFacts(client, logs.filter((l) => l.blockNumber > BigInt(to)), all, 9_000);
  assert.deepEqual([rest.swaps.length, rest.to], [5, 9_000]);
});

test("two readers after different swaps of one crowded block both get their senders from the one answer", async () => {
  const { client, asked } = node();
  const logs = Array.from({ length: 16 }, (_, n) => log(91, n));
  const [even, odd] = await Promise.all([0, 1].map((side) => swapFacts(client, logs, (l) => l.logIndex % 2 === side, 95)));
  assert.deepEqual(asked, { "whole 91": 1 });
  assert.equal(even!.swaps.filter((s) => s.sender).length, 8);
  assert.equal(odd!.swaps.filter((s) => s.sender).length, 8);
});
