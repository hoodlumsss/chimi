import assert from "node:assert/strict";
import { test } from "node:test";
import { HOOK_FEE_BPS, HOOK_SNIPE_START_BPS, MAX_START_MCAP, MIN_START_MCAP, hitWalletLimit, hookFallMoments, hookSnipeAt, hookSnipeBps, startMcapFrom } from "../src/lib/chimi/hook-rules.ts";

test("a hook coin opens where the first pad's coins do", () => {
  // The pad's setting today: about a 1.1065 ETH market cap for the whole supply.
  const mcap = startMcapFrom(1_180_308_761_395_051_186n);
  assert.ok(mcap > 1_106_000_000_000_000_000n && mcap < 1_107_000_000_000_000_000n, String(mcap));
  // Unreadable or empty: the same figure, from the price the pad had when hook launches were built.
  assert.equal(startMcapFrom(undefined), mcap);
  assert.equal(startMcapFrom(0n), mcap);
  // It follows the pad when the owner moves it.
  assert.equal(startMcapFrom(2n * 1_180_308_761_395_051_186n), (2n * 1_180_308_761_395_051_186n * 10n ** 27n) / 1_066_666_666_666_666_666_666_666_666n);
});

test("the opening market cap stays inside the launcher's limits", () => {
  assert.equal(startMcapFrom(1n), MIN_START_MCAP);
  assert.equal(startMcapFrom(10n ** 30n), MAX_START_MCAP);
});

test("the early-buy fee starts at 98% and falls in a straight line to nothing", () => {
  assert.equal(hookSnipeBps(0, 60), HOOK_SNIPE_START_BPS - HOOK_FEE_BPS);
  assert.equal(hookSnipeBps(30, 60), 4_900);
  assert.equal(hookSnipeBps(59, 60), Math.floor(9_800 / 60));
  assert.equal(hookSnipeBps(60, 60), 0);
  assert.equal(hookSnipeBps(600, 60), 0);
  // The hook's own sum floors, and so does this.
  assert.equal(hookSnipeBps(1, 7), Math.floor((9_800 * 6) / 7));
});

test("a coin without anti-snipe never charges", () => {
  assert.equal(hookSnipeBps(0, 0), 0);
  assert.deepEqual(hookSnipeAt(0, 0, 1_000), { on: false, cutBps: 0, keptBps: 10_000, left: 0 });
  assert.deepEqual(hookSnipeAt(1_000, 0, 1_000), { on: false, cutBps: 0, keptBps: 10_000, left: 0 });
});

test("where a fall stands at a moment", () => {
  assert.deepEqual(hookSnipeAt(1_000, 300, 1_000), { on: true, cutBps: 9_800, keptBps: 200, left: 300 });
  assert.deepEqual(hookSnipeAt(1_000, 300, 1_150), { on: true, cutBps: 4_900, keptBps: 5_100, left: 150 });
  assert.deepEqual(hookSnipeAt(1_000, 300, 1_300), { on: false, cutBps: 0, keptBps: 10_000, left: 0 });
  // A clock a little behind the launch reads as its first second, never as a bigger fee.
  assert.deepEqual(hookSnipeAt(1_000, 300, 990), { on: true, cutBps: 9_800, keptBps: 200, left: 300 });
});

test("the launch form's five moments end with nothing charged", () => {
  const moments = hookFallMoments(120);
  assert.deepEqual(moments.map((m) => m.at), [0, 30, 60, 90, 120]);
  assert.deepEqual(moments.map((m) => m.keptBps), [200, 2_650, 5_100, 7_550, 10_000]);
  assert.deepEqual(hookFallMoments(0), []);
});

test("the opening wallet limit is recognised inside Uniswap's wrapped error", () => {
  // What the node answered on a fork when a buy would have put a wallet over the limit: Uniswap's WrappedError around
  // the coin's own MaxWalletExceeded (selector 2ce93b59).
  const data =
    "0x90bfb865000000000000000000000000a86e6e26ffb9d93c0097dcd34d6c3bbd54031f61a9059cbb00000000000000000000000000000000000000000000000000000000" +
    "000000000000000000000000000000000000000000000000000000000000008000000000000000000000000000000000000000000000000000000000000000c0" +
    "00000000000000000000000000000000000000000000000000000000000000042ce93b5900000000000000000000000000000000000000000000000000000000";
  const selector = "2ce93b59";
  assert.equal(hitWalletLimit(new Error(`execution reverted: custom error 0x90bfb865: ${data.slice(10)}`), selector), true);
  // viem nests the node's answer several causes deep.
  assert.equal(hitWalletLimit({ shortMessage: "The contract function reverted.", cause: { cause: { data } } }, selector), true);
  assert.equal(hitWalletLimit(new Error("execution reverted: TooLittleOut"), selector), false);
  assert.equal(hitWalletLimit({ cause: { data: "0x90bfb865" } }, selector), false);
  assert.equal(hitWalletLimit(undefined, selector), false);
});
