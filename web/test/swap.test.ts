import assert from "node:assert/strict";
import { test } from "node:test";
import { popularCoins, pushRecent, shareOf } from "../src/lib/chimi/swap-rules.ts";

const coin = (token: string, preview = false) => ({ token, preview });

test("popular: most traded first, then biggest market cap fills the rest", () => {
  const coins = [coin("0xA"), coin("0xB"), coin("0xC"), coin("0xD")];
  const stats = {
    "0xa": { capEth: 9, volEth: 0 },
    "0xb": { capEth: 1, volEth: 2, change: -12 },
    "0xc": { capEth: 3, volEth: 5, change: 40 },
    "0xd": { capEth: 4 },
  };
  const out = popularCoins(coins, stats, 3);
  assert.deepEqual(
    out.map((p) => p.coin.token),
    ["0xC", "0xB", "0xA"],
  );
  assert.equal(out[0]!.change, 40);
  assert.equal(out[2]!.volEth, 0);
  assert.equal(out[2]!.known, true);
  assert.equal(popularCoins(coins, stats, 4)[3]!.known, false);
});

test("popular: preview coins and coins without stats", () => {
  const out = popularCoins([coin("0xA", true), coin("0xB")], {});
  assert.deepEqual(
    out.map((p) => p.coin.token),
    ["0xB"],
  );
  assert.equal(out[0]!.capEth, 0);
});

test("shareOf keeps the gas reserve back from ETH only", () => {
  assert.equal(shareOf(1_000n, 50), 500n);
  assert.equal(shareOf(1_000n, 100, 200n), 800n);
  assert.equal(shareOf(1_000n, 20, 200n), 160n);
  assert.equal(shareOf(100n, 100, 200n), 0n);
});

test("pushRecent puts the newest first, once, lowercase, capped", () => {
  assert.deepEqual(pushRecent(["0xa", "0xb"], "0xB"), ["0xb", "0xa"]);
  assert.deepEqual(pushRecent(["0xa", "0xb", "0xc"], "0xd", 3), ["0xd", "0xa", "0xb"]);
});
