import assert from "node:assert/strict";
import { test } from "node:test";
import { LOG_CAP, MAX_ASKS, everyLog, type LogPlace } from "../src/lib/chimi/explorer-rules.ts";

const hex = (n: number) => `0x${n.toString(16)}`;
/** One log in each transaction, `perBlock` transactions to a block, from block 100 on. */
const chain = (count: number, perBlock: number): LogPlace[] =>
  Array.from({ length: count }, (_, i) => ({ blockNumber: hex(100 + Math.floor(i / perBlock)), transactionHash: hex(i), logIndex: "0x0" }));

/** Answers as GIWA's explorer does: the oldest 1,000 logs from a block on, however often it is asked. */
function explorer(logs: LogPlace[]) {
  const asked: bigint[] = [];
  const ask = async (from: bigint) => {
    asked.push(from);
    return logs.filter((log) => BigInt(log.blockNumber) >= from).slice(0, LOG_CAP);
  };
  return { ask, asked };
}

test("a short list takes one request", async () => {
  const { ask, asked } = explorer(chain(999, 3));
  assert.equal((await everyLog(ask, 5n)).length, 999);
  assert.deepEqual(asked, [5n]);
});

test("a long list is read to its end, each log once and in order, even when an answer is cut inside a block", async () => {
  const logs = chain(2_750, 3);
  // 1,000 isn't a multiple of 3, so the first answer ends partway through a block.
  assert.equal(logs[999]!.blockNumber, logs[1_000]!.blockNumber);
  const { ask, asked } = explorer(logs);
  assert.deepEqual(await everyLog(ask, 0n), logs);
  assert.equal(asked.length, 3);
});

test("exactly one full answer is followed by a second look", async () => {
  const { ask, asked } = explorer(chain(LOG_CAP, 1));
  assert.equal((await everyLog(ask, 0n)).length, LOG_CAP);
  assert.equal(asked.length, 2);
});

test("two logs in one transaction are two logs", async () => {
  const logs = [0, 1].map((i) => ({ blockNumber: hex(7), transactionHash: "0xaa", logIndex: hex(i) }));
  assert.equal((await everyLog(explorer(logs).ask, 0n)).length, 2);
});

test("stops rather than ask the same thing again", async () => {
  // A block with more logs than one answer holds: asking from it again would bring the same answer for good.
  const crowded = explorer(chain(3_000, 3_000));
  await assert.rejects(everyLog(crowded.ask, 0n));
  assert.equal(crowded.asked.length, 2);
  // Newest first: the last block reached is the oldest, so there is nowhere to go on from.
  const backwards = explorer(chain(3_000, 1).reverse());
  await assert.rejects(everyLog(backwards.ask, 0n));
  assert.equal(backwards.asked.length, 1);
});

test("gives up on a list too long to read, and passes on a failed request", async () => {
  const endless = explorer(chain(LOG_CAP * (MAX_ASKS + 1), 1));
  await assert.rejects(everyLog(endless.ask, 0n), /too many/);
  assert.equal(endless.asked.length, MAX_ASKS);
  await assert.rejects(everyLog(() => Promise.reject(new Error("explorer 429")), 0n), /429/);
});
