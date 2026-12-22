// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { buyToCopy, linkEth, sameSize, usualSize } from "../src/lib/chimi/copy-rules.ts";

const ETH = 10n ** 18n;
const FAMOUS = "0xAbCdEf0000000000000000000000000000000001" as const;
const SOMEONE = "0x0000000000000000000000000000000000000002" as const;
const buy = (recipient: `0x${string}`, ethAmount: bigint, more: { buy?: boolean; received?: true } = {}) => ({ recipient, buy: true, ethAmount, ...more });

test("a copy link names a wallet only when that wallet bought", () => {
  const trades = [buy(SOMEONE, ETH), buy(FAMOUS, ETH, { buy: false }), buy(SOMEONE, 2n * ETH)];
  assert.equal(buyToCopy(trades, FAMOUS.toLowerCase(), 250), undefined, "it only ever sold");
  assert.equal(buyToCopy(undefined, FAMOUS), undefined, "nothing read yet");
  assert.equal(buyToCopy(trades, undefined), undefined);
});

test("coins someone else bought for a wallet are not its buy", () => {
  const planted = buy(FAMOUS, ETH / 1000n, { received: true });
  assert.equal(buyToCopy([planted], FAMOUS), undefined);
  const own = buy(FAMOUS, 3n * ETH);
  assert.equal(buyToCopy([own, planted], FAMOUS), own);
});

test("the size comes from the trade; the link's only picks between several", () => {
  const first = buy(FAMOUS, ETH / 2n);
  const last = buy(FAMOUS, ETH / 10n);
  const trades = [first, buy(SOMEONE, 7n * ETH), last];
  assert.equal(buyToCopy(trades, FAMOUS.toLowerCase()), last, "the newest");
  assert.equal(buyToCopy(trades, FAMOUS.toLowerCase(), 0.5), first, "the one the link was made from");
  assert.equal(buyToCopy(trades, FAMOUS.toLowerCase(), 250), last, "a made-up size changes nothing");
});

test("a link's size is a plain possible amount or nothing", () => {
  assert.equal(linkEth("0.25"), 0.25);
  assert.equal(linkEth(3), 3);
  for (const bad of [undefined, "", "abc", "-1", 0, "1e400", Infinity, 1e12, NaN]) assert.equal(linkEth(bad), undefined, String(bad));
});

test("the same size is offered as it would be typed, and not at all when it's nonsense", () => {
  assert.equal(sameSize((123_456n * ETH) / 1_000_000n), "0.1235");
  assert.equal(sameSize(ETH / 100n), "0.01");
  assert.equal(sameSize(ETH / 10_000n), "0.0001");
  assert.equal(sameSize(1n), undefined, "dust would read as 1e-18");
  assert.equal(sameSize(0n), undefined);
  assert.equal(sameSize(5_000n * ETH), undefined);
});

test("only one of the usual sizes is remembered as this browser's own", () => {
  assert.equal(usualSize("0.05"), "0.05");
  assert.equal(usualSize("250"), "0.01", "someone else's size saved before");
  assert.equal(usualSize("1e9"), "0.01");
  assert.equal(usualSize(null), "0.01");
});
