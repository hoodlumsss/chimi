import assert from "node:assert/strict";
import { test } from "node:test";
import { dayVolume, newestTrades, trendingRows } from "../src/lib/chimi/trending-rules.ts";

const row = (token: string, facts: { volEth?: number; hour?: number; capEth?: number; order?: number; preview?: boolean } = {}) => ({
  token,
  name: token,
  symbol: token.toUpperCase(),
  order: facts.order ?? 0,
  capEth: facts.capEth ?? 0,
  volEth: facts.volEth,
  hour: facts.hour ?? 0,
  preview: facts.preview,
});

test("trending: the day's volume first, then the last hour's trades, then market cap", () => {
  const rows = [
    row("big", { capEth: 9 }),
    row("busy", { volEth: 2, hour: 1, capEth: 1 }),
    row("busier", { volEth: 5, capEth: 3 }),
    row("hourly", { volEth: 2, hour: 4, capEth: 0.5 }),
    row("small", { capEth: 0.2 }),
    row("tiny", { capEth: 0.1 }),
  ];
  assert.deepEqual(
    trendingRows(rows).map((r) => r.token),
    ["busier", "hourly", "busy", "big", "small"],
  );
  assert.deepEqual(
    trendingRows(rows, 2).map((r) => r.token),
    ["busier", "hourly"],
  );
});

test("trending: preview coins are left out, ties keep the factory's order, the input isn't touched", () => {
  const rows = [row("new", { order: 0 }), row("old", { order: 1 }), row("soon", { preview: true, volEth: 9 })];
  assert.deepEqual(
    trendingRows(rows).map((r) => r.token),
    ["new", "old"],
  );
  assert.deepEqual(
    rows.map((r) => r.token),
    ["new", "old", "soon"],
  );
  assert.deepEqual(trendingRows([]), []);
});

test("day volume adds every coin's, counting unread ones as nothing", () => {
  assert.equal(dayVolume([{ volEth: 1.5 }, { volEth: undefined }, { volEth: 0.25 }]), 1.75);
  assert.equal(dayVolume([]), 0);
});

test("newest trades: the last day only, newest first by time, block, then place in the block", () => {
  const t = (id: string, time: number, block: bigint, index?: number) => ({ id, swap: { time, block, index } });
  const now = 100_000;
  const items = [t("old", now - 90_000, 1n), t("a", now - 50, 10n, 0), t("b", now - 50, 10n, 2), t("c", now - 50, 11n), t("d", now - 10, 9n)];
  assert.deepEqual(
    newestTrades(items, now).map((i) => i.id),
    ["d", "c", "b"],
  );
  assert.deepEqual(
    newestTrades(items, now, 10).map((i) => i.id),
    ["d", "c", "b", "a"],
  );
});
