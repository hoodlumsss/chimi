// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CLOSE_WAIT_MS,
  MIN_TRADE_ETH,
  closable,
  closeDays,
  dayEndMs,
  emptyBook,
  keepProfiles,
  kstDay,
  leagueOf,
  sameSettings,
  score,
  summarize,
  trimBook,
  unanswered,
  type PointsFile,
  type PointsSettings,
} from "../src/lib/chimi/points-rules.ts";

const settings: PointsSettings = {
  chainId: 91342,
  factory: "0x8d051f7FCf2F67f272b6ec96dAf2e9a847633394",
  dailyPool: 100_000,
  creatorShare: 0.1,
  seasonStart: "2026-10-24",
};
const A = "0x000000000000000000000000000000000000000a";
const B = "0x000000000000000000000000000000000000000b";
const C = "0x000000000000000000000000000000000000000c"; // a creator
const N = "0x00000000000000000000000000000000000000ee"; // no Dojang
const ts = (iso: string) => Date.parse(iso) / 1000;
const book = () => emptyBook(settings, 0, 0);
const at = (b: ReturnType<typeof book>, iso: string) => Object.assign(b, { throughTs: ts(iso) });
const dojang = (w: string) => w !== N;

test("days are KST dates", () => {
  assert.equal(kstDay(ts("2026-10-24T14:59:59Z")), "2026-10-24");
  assert.equal(kstDay(ts("2026-10-24T15:00:00Z")), "2026-10-25", "midnight in Seoul is 15:00 UTC");
  assert.equal(dayEndMs("2026-10-24"), Date.parse("2026-10-24T15:00:00Z"));
});

test("a day's pool is shared by weight, with the creator's cut", () => {
  const b = book();
  score(b, { wallet: A, creator: C, eth: 0.3, ts: ts("2026-10-24T01:00:00Z") });
  score(b, { wallet: B, creator: C, eth: 0.1, ts: ts("2026-10-24T05:00:00Z") });
  closeDays(at(b, "2026-10-24T14:59:59Z"), dojang);
  assert.equal(b.days.length, 0, "the day isn't over until midnight KST");
  closeDays(at(b, "2026-10-24T15:00:00Z"), dojang);
  const [day] = b.days;
  assert.equal(day!.day, "2026-10-24");
  assert.ok(Math.abs(day!.volume - 0.4) < 1e-12);
  // weights: A 0.3, B 0.1, C 0.04 → total 0.44
  assert.ok(Math.abs(day!.points[A]! - (100_000 * 0.3) / 0.44) < 1e-6);
  assert.ok(Math.abs(day!.points[C]! - (100_000 * 0.04) / 0.44) < 1e-6);
  const total = Object.values(day!.points).reduce((s, p) => s + p, 0);
  assert.ok(Math.abs(total - 100_000) < 1e-6);
  assert.equal(b.open.length, 0);
});

test("wallets without a Dojang are left out, and the rest share the whole pool", () => {
  const b = book();
  score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T01:00:00Z") });
  score(b, { wallet: N, creator: C, eth: 9, ts: ts("2026-10-24T02:00:00Z") });
  closeDays(at(b, "2026-10-25T00:00:00Z"), dojang);
  const [day] = b.days;
  assert.equal(day!.points[N], undefined);
  assert.equal(JSON.stringify(day).includes(N), false, "an address that earned nothing isn't kept");
  // A 1, C 0.1 + 0.9 (the creator still earns from an unverified trader's volume)
  assert.ok(Math.abs(day!.points[A]! - 50_000) < 1e-6);
  assert.ok(Math.abs(day!.points[C]! - 50_000) < 1e-6);
});

test("a creator's own trades on their coin don't count", () => {
  const b = book();
  score(b, { wallet: C, creator: C, eth: 5, ts: ts("2026-10-24T01:00:00Z") });
  assert.equal(b.open.length, 0);
});

test("days before the season and closed days don't change", () => {
  const b = book();
  score(b, { wallet: A, creator: C, eth: 5, ts: ts("2026-10-23T12:00:00Z") }); // 10-23 21:00 KST
  score(b, { wallet: A, creator: C, eth: 5, ts: ts("2026-10-23T16:00:00Z") }); // 10-24 01:00 KST
  closeDays(at(b, "2026-10-25T00:00:00Z"), dojang);
  score(b, { wallet: B, creator: C, eth: 100, ts: ts("2026-10-24T13:00:00Z") });
  assert.deepEqual(b.days.map((d) => d.day), ["2026-10-24"]);
  assert.equal(b.days[0]!.points[B], undefined);
  assert.equal(b.open.length, 0);
});

test("closable lists only days the book has read past", () => {
  const b = book();
  score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T01:00:00Z") });
  score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-25T01:00:00Z") });
  assert.deepEqual(closable(at(b, "2026-10-25T03:00:00Z")).map((d) => d.day), ["2026-10-24"]);
});

test("today's live estimate counts Dojang wallets only", () => {
  const b = book();
  score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T01:00:00Z") });
  score(b, { wallet: N, creator: C, eth: 1, ts: ts("2026-10-24T01:00:00Z") });
  b.profiles[A] = { name: "tile", verified: true, at: 0 };
  b.profiles[C] = { name: null, verified: true, at: 0 };
  b.profiles[N] = { name: null, verified: false, at: 0 };
  const live = summarize(b).live!;
  assert.deepEqual(live.standings.map((s) => s.wallet), [A, C]);
  assert.ok(Math.abs(live.standings.reduce((s, x) => s + x.points, 0) - 100_000) < 1e-6);
  assert.equal(live.volume, 2);
});

test("a book under other settings starts over", () => {
  const saved = JSON.parse(JSON.stringify(book()));
  assert.ok(sameSettings(saved, settings));
  assert.ok(!sameSettings(saved, { ...settings, seasonStart: "2026-11-01" }));
});

test("leagues by rank", () => {
  assert.equal(leagueOf(1, 500).name, "Chimi");
  assert.equal(leagueOf(6, 500).name, "Yongmaru");
  assert.equal(leagueOf(200, 500).name, "Seokkarae");
  assert.equal(leagueOf(201, 500).name, "Juchutdol");
  assert.equal(leagueOf(1, 3).name, "Chimi", "someone is always at the top");
});

// Leads: a followed wallet earns when a follower buys the same coin after it.
const COIN = "0xc0ffee0000000000000000000000000000000001";
const OTHER_COIN = "0xc0ffee0000000000000000000000000000000002";
const follows = (map: Record<string, string[]>) => (wallet: string) => map[wallet] ?? [];
const weights = (b: ReturnType<typeof book>) => b.open[0]!.weights;
const close = (x: number, y: number) => assert.ok(Math.abs(x - y) < 1e-12, `${x} is not ${y}`);

test("a follower's buy after yours earns you a tenth of it", () => {
  const b = book();
  const f = follows({ [B]: [A] });
  assert.equal(score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T01:00:00Z"), token: COIN, buy: true }, f), undefined, "the first buy follows nobody");
  const lead = score(b, { wallet: B, creator: C, eth: 0.4, ts: ts("2026-10-24T02:00:00Z"), token: COIN, buy: true }, f);
  // The lead comes back, so the leader can be told in their inbox.
  assert.deepEqual(lead, { leader: A, follower: B, token: COIN.toLowerCase(), eth: 0.4, ts: ts("2026-10-24T02:00:00Z") });
  close(weights(b)[A]!, 1 + 0.04);
  close(weights(b)[B]!, 0.4); // nothing is taken from the buyer
  close(weights(b)[C]!, 0.14); // the creator's cut is unchanged
  assert.deepEqual(b.led, { [A]: { n: 1, eth: 0.4 } });
});

test("a lead is capped at the size of your own buy", () => {
  const b = book();
  const f = follows({ [B]: [A] });
  score(b, { wallet: A, creator: C, eth: 0.01, ts: ts("2026-10-24T01:00:00Z"), token: COIN, buy: true }, f);
  score(b, { wallet: B, creator: C, eth: 5, ts: ts("2026-10-24T02:00:00Z"), token: COIN, buy: true }, f);
  close(weights(b)[A]!, 0.01 + 0.001);
  assert.deepEqual(b.led, { [A]: { n: 1, eth: 0.01 } });
});

test("no lead without following, for another coin, for a sell, or after a day", () => {
  const first = { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T01:00:00Z"), token: COIN, buy: true };
  // B doesn't follow A.
  let b = book();
  score(b, first, follows({}));
  score(b, { wallet: B, creator: C, eth: 1, ts: ts("2026-10-24T02:00:00Z"), token: COIN, buy: true }, follows({}));
  close(weights(b)[A]!, 1);
  // B follows A but buys a different coin.
  b = book();
  score(b, first, follows({ [B]: [A] }));
  score(b, { wallet: B, creator: C, eth: 1, ts: ts("2026-10-24T02:00:00Z"), token: OTHER_COIN, buy: true }, follows({ [B]: [A] }));
  close(weights(b)[A]!, 1);
  // B follows A but is selling.
  b = book();
  score(b, first, follows({ [B]: [A] }));
  score(b, { wallet: B, creator: C, eth: 1, ts: ts("2026-10-24T02:00:00Z"), token: COIN, buy: false }, follows({ [B]: [A] }));
  close(weights(b)[A]!, 1);
  // A sold rather than bought: a sale leads nobody.
  b = book();
  score(b, { ...first, buy: false }, follows({ [B]: [A] }));
  score(b, { wallet: B, creator: C, eth: 1, ts: ts("2026-10-24T02:00:00Z"), token: COIN, buy: true }, follows({ [B]: [A] }));
  close(weights(b)[A]!, 1);
  // More than a day later.
  b = book();
  score(b, first, follows({ [B]: [A] }));
  score(b, { wallet: B, creator: C, eth: 1, ts: ts("2026-10-25T01:00:01Z"), token: COIN, buy: true }, follows({ [B]: [A] }));
  assert.equal(b.led, undefined);
});

test("the most recent followed buyer leads, and a wallet never leads itself", () => {
  const b = book();
  const D = "0x000000000000000000000000000000000000000d";
  const f = follows({ [B]: [A, D], [A]: [A] });
  score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T01:00:00Z"), token: COIN, buy: true }, f);
  score(b, { wallet: D, creator: C, eth: 1, ts: ts("2026-10-24T02:00:00Z"), token: COIN, buy: true }, f);
  score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T03:00:00Z"), token: COIN, buy: true }, f); // A again: not its own leader
  score(b, { wallet: D, creator: C, eth: 1, ts: ts("2026-10-24T04:00:00Z"), token: COIN, buy: true }, f);
  score(b, { wallet: B, creator: C, eth: 1, ts: ts("2026-10-24T05:00:00Z"), token: COIN, buy: true }, f);
  assert.deepEqual(b.led, { [D]: { n: 1, eth: 1 } });
  close(weights(b)[D]!, 2 + 0.1);
  close(weights(b)[A]!, 2);
});

test("a creator doesn't lead on their own coin, and old swaps without a side still score", () => {
  const b = book();
  const f = follows({ [B]: [C] });
  score(b, { wallet: C, creator: C, eth: 1, ts: ts("2026-10-24T01:00:00Z"), token: COIN, buy: true }, f); // the creator's own buy
  score(b, { wallet: B, creator: C, eth: 1, ts: ts("2026-10-24T02:00:00Z"), token: COIN, buy: true }, f);
  close(weights(b)[C]!, 0.1); // the creator's cut only
  assert.equal(b.led, undefined);
  score(b, { wallet: A, creator: C, eth: 2, ts: ts("2026-10-24T03:00:00Z") }); // as the reader called it before leads
  close(weights(b)[A]!, 2);
});

test("a lead only pays a wallet with a Dojang, like every other point", () => {
  const b = book();
  const f = follows({ [A]: [N] });
  score(b, { wallet: N, creator: C, eth: 1, ts: ts("2026-10-24T01:00:00Z"), token: COIN, buy: true }, f);
  score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T02:00:00Z"), token: COIN, buy: true }, f);
  close(weights(b)[N]!, 1.1);
  closeDays(at(b, "2026-10-24T15:00:00Z"), dojang);
  assert.equal(b.days[0]!.points[N], undefined);
});

test("dust and coins bought by someone else count nowhere and leave no address behind", () => {
  const b = book();
  const f = follows({ [B]: [A], [A]: [N] });
  score(b, { wallet: N, creator: C, eth: MIN_TRADE_ETH * 0.99, ts: ts("2026-10-24T01:00:00Z"), token: COIN, buy: true }, f);
  score(b, { wallet: A, creator: C, eth: 5, ts: ts("2026-10-24T01:10:00Z"), token: COIN, buy: true, received: true }, f);
  assert.equal(b.open.length, 0);
  assert.deepEqual(b.buys ?? {}, {}, "neither can lead anyone");
  assert.equal(score(b, { wallet: B, creator: C, eth: 1, ts: ts("2026-10-24T02:00:00Z"), token: COIN, buy: true }, f), undefined, "B follows A, but A only received coins");
  assert.equal(score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T03:00:00Z"), token: COIN, buy: true, received: true }, follows({ [A]: [B] })), undefined, "and receiving coins follows nobody");
  assert.deepEqual(Object.keys(weights(b)).sort(), [B, C].sort());
  assert.equal(b.led, undefined);
  score(b, { wallet: A, creator: C, eth: MIN_TRADE_ETH, ts: ts("2026-10-24T04:00:00Z") });
  close(weights(b)[A]!, MIN_TRADE_ETH);
});

const HOUR = 3_600_000;
const twoTraders = () => {
  const b = book();
  score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T01:00:00Z") });
  score(b, { wallet: B, creator: C, eth: 1, ts: ts("2026-10-24T02:00:00Z") });
  return at(b, "2026-10-24T15:00:00Z") as PointsFile;
};

test("a day stays open while the chain hasn't answered about a wallet in it, and closes right once it has", () => {
  const b = twoTraders();
  const t0 = 1_800_000_000_000;
  assert.deepEqual(unanswered(b, b.open[0]!).sort(), [A, B, C].sort(), "everyone is asked about at first");
  keepProfiles(b, { [A]: { name: null, verified: true, at: t0 + 5 }, [C]: { name: null, verified: true, at: t0 + 5 }, [B]: { name: null, verified: false, unknown: true, at: t0 + 5 } });
  closeDays(b, (w) => (w === B ? undefined : true), t0);
  assert.equal(b.days.length, 0);
  assert.equal(b.open[0]!.held, t0);
  assert.deepEqual(unanswered(b, b.open[0]!), [B], "the next try only asks about the one that is missing");
  // A new day's trades still go in meanwhile.
  score(b, { wallet: A, creator: C, eth: 2, ts: ts("2026-10-24T16:00:00Z") });
  assert.equal(b.open.length, 2);
  closeDays(b, () => true, t0 + HOUR);
  assert.deepEqual(b.days.map((d) => d.day), ["2026-10-24"]);
  assert.ok(Math.abs(b.days[0]!.points[B]! - 100_000 / 2.2) < 1e-6, "B has its share");
  assert.equal(b.open.length, 1);
});

test("a day isn't held for ever: after the wait the last known Dojang decides", () => {
  const t0 = 1_800_000_000_000;
  const never = () => undefined;
  for (const known of [true, false, undefined]) {
    const b = twoTraders();
    keepProfiles(b, { [A]: { name: null, verified: true, at: t0 - HOUR } });
    if (known !== undefined) keepProfiles(b, { [B]: { name: null, verified: known, at: t0 - HOUR } });
    closeDays(b, never, t0);
    closeDays(b, never, t0 + CLOSE_WAIT_MS - 1);
    assert.equal(b.days.length, 0, "not a moment early, and the wait doesn't start again");
    closeDays(b, never, t0 + CLOSE_WAIT_MS);
    assert.equal(b.days.length, 1);
    assert.equal(b.days[0]!.points[B] !== undefined, known === true);
    assert.ok(b.days[0]!.points[A]! > 0);
  }
});

test("one held day doesn't keep another from closing", () => {
  const b = twoTraders();
  score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T16:00:00Z") });
  at(b, "2026-10-25T15:00:00Z");
  closeDays(b, (w) => (w === B ? undefined : true), 1_800_000_000_000);
  assert.deepEqual(b.days.map((d) => d.day), ["2026-10-25"]);
  assert.deepEqual(b.open.map((d) => d.day), ["2026-10-24"]);
  closeDays(b, () => true, 1_800_000_000_000 + HOUR);
  assert.deepEqual(b.days.map((d) => d.day), ["2026-10-24", "2026-10-25"], "closed days stay in order");
});

test("a refused read keeps the old name and Dojang, and says nothing about a wallet never seen", () => {
  const b = book() as PointsFile;
  keepProfiles(b, { [A]: { name: "han.up.id", verified: true, at: 1 }, [B]: { name: "min.up.id", verified: true, at: 1 } });
  keepProfiles(b, {
    [A]: { name: null, verified: false, at: 9, unknown: true, nameUnknown: true },
    [B]: { name: null, verified: false, at: 9, nameUnknown: true },
    [C]: { name: "new.up.id", verified: false, at: 9, unknown: true },
    [N]: { name: null, verified: true, at: 9, nameUnknown: true },
  });
  assert.deepEqual(b.profiles, {
    [A]: { name: "han.up.id", verified: true, at: 1 }, // still due for another try
    [B]: { name: "min.up.id", verified: false, at: 9 }, // the Dojang was answered: it's gone
    [N]: { name: null, verified: true, at: 9 },
  });
});

test("the book forgets profiles no board shows and buys that can't lead any more", () => {
  const b = book() as PointsFile;
  score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T01:00:00Z"), token: COIN, buy: true });
  score(b, { wallet: N, creator: C, eth: 1, ts: ts("2026-10-24T02:00:00Z"), token: COIN, buy: true });
  keepProfiles(b, Object.fromEntries([A, B, C, N].map((w) => [w, { name: null, verified: w !== N, at: 1 }])));
  trimBook(b);
  assert.deepEqual(Object.keys(b.profiles).sort(), [A, C, N].sort(), "B is on no board; N traded today");
  at(b, "2026-10-25T01:30:00Z");
  closeDays(b, dojang);
  trimBook(b);
  assert.deepEqual(Object.keys(b.profiles).sort(), [A, C].sort());
  assert.deepEqual(b.buys![COIN]!.map((x) => x.w), [N], "A's buy is more than a day old");
  at(b, "2026-10-26T01:30:00Z");
  trimBook(b);
  assert.deepEqual(b.buys, {});
});

test("a book saved before any of this loads, and its closed days stay as they were", () => {
  const old = JSON.parse(
    JSON.stringify({
      ...emptyBook(settings, 10, ts("2026-10-25T15:00:00Z")),
      days: [{ day: "2026-10-24", points: { [A]: 60_000, [C]: 40_000 }, volume: 3, unverified: [N, B] }],
      open: [{ day: "2026-10-25", weights: { [B]: 1, [N]: 0.0001 }, volume: 1.0001 }],
      profiles: { [A]: { name: null, verified: true, at: 1 }, [N]: { name: null, verified: false, at: 1 }, [B]: { name: null, verified: true, at: 1 } },
    }),
  ) as PointsFile;
  const day = structuredClone(old.days[0]);
  assert.equal(sameSettings(old, settings), true);
  closeDays(old, dojang);
  trimBook(old);
  assert.deepEqual(old.days[0], day);
  assert.deepEqual(old.days[1], { day: "2026-10-25", points: { [B]: 100_000 }, volume: 1.0001, unverified: [] });
  assert.deepEqual(Object.keys(old.profiles).sort(), [A, B].sort());
  assert.equal(summarize(old).season[0]!.wallet, B);
});

test("a closed day still has the list that pages opened before a deploy read without a guard", () => {
  const b = book();
  score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T01:00:00Z") });
  score(b, { wallet: N, creator: C, eth: 1, ts: ts("2026-10-24T01:00:00Z") });
  closeDays(at(b, "2026-10-24T15:00:00Z"), dojang);
  assert.deepEqual(b.days.map((d) => d.unverified), [[]]);
});

test("a day that is over but held open is not shown as today", () => {
  const b = book();
  score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T01:00:00Z") });
  b.profiles[A] = { name: null, verified: true, at: 0 };
  assert.equal(summarize(b).live?.day, "2026-10-24");
  b.open[0]!.held = 1;
  assert.equal(summarize(b).live, null, "nobody has traded since midnight");
  score(b, { wallet: A, creator: C, eth: 1, ts: ts("2026-10-24T16:00:00Z") });
  assert.equal(summarize(b).live?.day, "2026-10-25");
});
