// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { recoverMessageAddress } from "viem";
import {
  applyAction,
  askedKey,
  closeHouse,
  checkMotto,
  checkName,
  currentStint,
  emptyHouses,
  houseMessage,
  LOCK_DAYS,
  MAX_MEMBERS,
  REQUEST_DAYS,
  checkImage,
  lockedUntil,
  membersOf,
  requestOf,
  requestsFor,
  isLook,
  publicHouses,
  requestEnded,
  scoreHouses,
  settledAsks,
  SIGNATURE_TTL_MS,
  suggestTag,
  type HouseAction,
  type HouseContext,
  type HousesDoc,
  type Stint,
} from "../src/lib/chimi/house-rules.ts";
import { DOJANG_UNREAD } from "../src/lib/chimi/known-profile-rules.ts";
import { signedOnce } from "../src/lib/chimi/last-action-rules.ts";
import { emptyBook, kstDay, summarize } from "../src/lib/chimi/points-rules.ts";

const ON = { site: "www.chimi.club", network: "GIWA Sepolia", chainId: 91342 };

const DAY = 86_400_000;
const T0 = Date.parse("2026-11-10T12:00:00Z");
const W = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const found = (tag: string, name = `House ${tag}`): HouseAction => ({ type: "found", tag, name, seal: "龍", ink: "seal", motto: "" });

function run(state: HousesDoc, wallet: string, action: HouseAction, now = T0, verified = true) {
  const out = applyAction(state, wallet, action, now, { verified });
  if ("error" in out) throw new Error(out.error);
  return out.state;
}
const refused = (state: HousesDoc, wallet: string, action: HouseAction, now = T0, verified = true) => {
  const out = applyAction(state, wallet, action, now, { verified });
  assert.ok("error" in out, `expected ${action.type} to be refused`);
  return out.error;
};

test("found, join and the house's roster", () => {
  let s = run(emptyHouses(), W(1), found("RIDGE", "Ridge Line"));
  s = run(s, W(2), { type: "join", tag: "RIDGE" });
  assert.equal(s.houses.RIDGE!.head, W(1));
  assert.deepEqual(membersOf(s, "RIDGE").map((m) => m.wallet), [W(1), W(2)]);
  assert.match(refused(s, W(3), found("RIDGE")), /taken/);
  assert.match(refused(s, W(3), found("RL", "ridge line")), /already exists/);
});

test("only Dojang wallets found or join", () => {
  let s = run(emptyHouses(), W(1), found("DOJ"));
  assert.match(refused(s, W(2), found("NEW"), T0, false), /Dojang/);
  assert.match(refused(s, W(2), { type: "join", tag: "DOJ" }, T0, false), /Dojang/);
  // Leaving never needs one: a wallet that lost its Dojang can still walk out.
  s = run(s, W(1), { type: "leave" }, T0 + 1, false);
  assert.equal(currentStint(s, W(1)), undefined);
});

test("the lock: leave any time, join elsewhere only after it", () => {
  let s = run(emptyHouses(), W(1), found("AAA"));
  s = run(s, W(2), found("BBB"));
  s = run(s, W(3), { type: "join", tag: "AAA" });
  assert.match(refused(s, W(3), { type: "join", tag: "BBB" }, T0 + DAY), /switch houses from/);
  s = run(s, W(3), { type: "leave" }, T0 + DAY);
  refused(s, W(3), { type: "join", tag: "BBB" }, T0 + 2 * DAY);
  // Going back to the house it left is fine during the lock.
  assert.equal(currentStint(run(s, W(3), { type: "join", tag: "AAA" }, T0 + 2 * DAY), W(3))!.tag, "AAA");
  s = run(s, W(3), { type: "join", tag: "BBB" }, T0 + LOCK_DAYS * DAY + 1);
  assert.equal(currentStint(s, W(3))!.tag, "BBB");
  s = run(s, W(3), { type: "join", tag: "AAA" }, T0 + 2 * LOCK_DAYS * DAY + 2);
  assert.equal(s.stints.filter((x) => x.wallet === W(3) && x.to === null).length, 1);
});

test("headship passes on, and an empty house closes", () => {
  let s = run(emptyHouses(), W(1), found("CAP"));
  s = run(s, W(2), { type: "join", tag: "CAP" }, T0 + 1);
  s = run(s, W(3), { type: "join", tag: "CAP" }, T0 + 2);
  s = run(s, W(1), { type: "leave" }, T0 + 3);
  assert.equal(s.houses.CAP!.head, W(2), "the longest-standing member takes over");
  s = run(s, W(2), { type: "leave" }, T0 + 4);
  s = run(s, W(3), { type: "leave" }, T0 + 5);
  assert.ok(s.houses.CAP!.closedAt);
  assert.match(refused(s, W(4), { type: "join", tag: "CAP" }), /doesn't exist/);
});

test("only the head removes members, and removal lifts the lock", () => {
  let s = run(emptyHouses(), W(1), found("RMV"));
  s = run(s, W(2), { type: "join", tag: "RMV" });
  s = run(s, W(9), found("ELSE"));
  assert.match(refused(s, W(2), { type: "remove", wallet: W(1) }), /Only the head/);
  s = run(s, W(1), { type: "remove", wallet: W(2) }, T0 + 1);
  assert.equal(currentStint(s, W(2)), undefined);
  s = run(s, W(2), { type: "join", tag: "ELSE" }, T0 + 2);
  assert.equal(currentStint(s, W(2))!.tag, "ELSE");
});

test("houses fill up", () => {
  let s = run(emptyHouses(), W(1), found("FULL"));
  for (let i = 2; i <= MAX_MEMBERS; i++) s = run(s, W(i), { type: "join", tag: "FULL" });
  assert.equal(membersOf(s, "FULL").length, MAX_MEMBERS);
  assert.match(refused(s, W(999), { type: "join", tag: "FULL" }), /is full/);
});

test("only the head changes the seal and motto", () => {
  let s = run(emptyHouses(), W(1), found("SEAL"));
  s = run(s, W(2), { type: "join", tag: "SEAL" });
  assert.match(refused(s, W(2), { type: "seal", seal: "虎", ink: "jade" }), /Only the head/);
  s = run(s, W(1), { type: "seal", seal: "虎", ink: "jade" });
  assert.deepEqual([s.houses.SEAL!.seal, s.houses.SEAL!.ink], ["虎", "jade"]);
  assert.match(refused(s, W(1), { type: "seal", seal: "X" as "虎", ink: "jade" }), /Pick a seal/);
  s = run(s, W(1), { type: "motto", motto: "  Tiles before towers.  " });
  assert.equal(s.houses.SEAL!.motto, "Tiles before towers.");
});

test("names, mottos and tags", () => {
  assert.equal(checkName("Ridge Line"), null);
  assert.equal(checkName("기와집"), null, "Korean names are fine");
  assert.ok(checkName("a"));
  assert.ok(checkName("visit scam.com now"));
  assert.ok(checkMotto("follow @someone"));
  assert.equal(checkMotto("Tiles before towers."), null);
  assert.equal(suggestTag("Ridge Line"), "RL");
  assert.equal(suggestTag("Moonshot"), "MOONS");
});

test("a day's points go to the house the wallet is in when the KST day ends", () => {
  // 2026-11-10 KST ends at 15:00 UTC on 11-10.
  const end = Date.parse("2026-11-10T15:00:00Z");
  let s = run(emptyHouses(), W(1), found("EAST"), end - DAY);
  s = run(s, W(2), found("WEST"), end - DAY);
  s = run(s, W(3), { type: "join", tag: "EAST" }, end - DAY);
  // W(3) leaves an hour after the day ends: the day still counts for EAST.
  s = run(s, W(3), { type: "leave" }, end + 3_600_000);
  s = run(s, W(4), { type: "join", tag: "WEST" }, end - 60_000); // joined a minute before the day ended
  const book = emptyBook({ chainId: 1, factory: W(0), dailyPool: 100, creatorShare: 0.1, seasonStart: "2026-11-01" }, 0, 0);
  book.days.push({ day: "2026-11-10", points: { [W(1)]: 10, [W(3)]: 30, [W(4)]: 60 }, volume: 1, unverified: [] });
  const [first, second] = scoreHouses(s, summarize(book));
  assert.deepEqual([first!.house.tag, first!.season], ["WEST", 60]);
  assert.deepEqual([second!.house.tag, second!.season], ["EAST", 40]);
});

test("the signed message names the action, wallet and time", async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const action: HouseAction = { type: "found", tag: "SIG", name: "Signed House", seal: "鳳", ink: "gold", motto: "Hi" };
  const message = houseMessage(action, account.address, T0, ON);
  assert.match(message, /^Chimi houses: found \[SIG\] Signed House\nSeal: 鳳 in gold/);
  assert.match(message, new RegExp(account.address.toLowerCase()));
  const signature = await account.signMessage({ message });
  assert.equal(await recoverMessageAddress({ message: houseMessage(action, account.address.toLowerCase(), T0, ON), signature }), account.address);
});

// ─── requests, the join choice and seal pictures ─────────────────────────────────────────────────────────────

const PIC = "https://3l7nlcmj1elkwe2g.public.blob.vercel-storage.com/chimi/house-ridge-AbC123.jpg";
const approving = (tag: string): HouseAction => ({ type: "found", tag, name: `House ${tag}`, seal: "龍", ink: "seal", motto: "", approve: true });

test("a house holds a hundred", () => {
  assert.equal(MAX_MEMBERS, 100);
});

test("in a house that approves, joining is a request the head answers", () => {
  let s = run(emptyHouses(), W(1), approving("APP"));
  assert.equal(s.houses.APP!.approve, true);
  s = run(s, W(2), { type: "join", tag: "APP" }, T0 + 1);
  assert.equal(currentStint(s, W(2)), undefined, "not in yet");
  assert.deepEqual(requestsFor(s, "APP", T0 + 2).map((r) => r.wallet), [W(2)]);
  assert.equal(run(s, W(2), { type: "join", tag: "APP" }, T0 + 2), s, "asking again changes nothing");
  // Only the head answers.
  s = run(s, W(3), { type: "join", tag: "APP" }, T0 + 3);
  assert.match(refused(s, W(3), { type: "accept", wallet: W(2) }, T0 + 4), /head/);
  s = run(s, W(1), { type: "accept", wallet: W(2) }, T0 + 5);
  assert.equal(currentStint(s, W(2))!.tag, "APP");
  assert.ok(lockedUntil(s, W(2), T0 + 6) > 0, "the lock starts when they're let in");
  s = run(s, W(1), { type: "reject", wallet: W(3) }, T0 + 7);
  assert.equal(currentStint(s, W(3)), undefined);
  assert.equal(requestsFor(s, "APP", T0 + 8).length, 0);
  assert.match(refused(s, W(1), { type: "accept", wallet: W(3) }, T0 + 9), /no request/);
});

test("a request still needs a Dojang, a free lock and a seat", () => {
  let s = run(emptyHouses(), W(1), approving("APP"));
  s = run(s, W(2), found("OTH"));
  assert.match(refused(s, W(3), { type: "join", tag: "APP" }, T0, false), /Dojang/);
  s = run(s, W(3), { type: "join", tag: "OTH" }, T0 + 1);
  assert.match(refused(s, W(3), { type: "join", tag: "APP" }, T0 + DAY), /switch houses from/);
});

test("one request at a time: asking another house replaces it, joining or founding drops it", () => {
  let s = run(emptyHouses(), W(1), approving("AAA"));
  s = run(s, W(2), approving("BBB"));
  s = run(s, W(3), found("OPEN"));
  s = run(s, W(9), { type: "join", tag: "AAA" }, T0 + 1);
  s = run(s, W(9), { type: "join", tag: "BBB" }, T0 + 2);
  assert.equal(requestOf(s, W(9), T0 + 3)!.tag, "BBB");
  assert.equal(requestsFor(s, "AAA", T0 + 3).length, 0);
  s = run(s, W(9), { type: "join", tag: "OPEN" }, T0 + 4);
  assert.equal(requestOf(s, W(9), T0 + 5), undefined, "joining an open house drops the request");
  s = run(s, W(8), { type: "join", tag: "AAA" }, T0 + 6);
  s = run(s, W(8), found("MINE"), T0 + 7);
  assert.equal(requestOf(s, W(8), T0 + 8), undefined, "founding drops it too");
});

test("a request can be withdrawn, and lapses on its own", () => {
  let s = run(emptyHouses(), W(1), approving("APP"));
  s = run(s, W(2), { type: "join", tag: "APP" }, T0 + 1);
  s = run(s, W(2), { type: "withdraw" }, T0 + 2);
  assert.equal(requestOf(s, W(2), T0 + 3), undefined);
  assert.equal(run(s, W(2), { type: "withdraw" }, T0 + 3), s, "nothing left to withdraw");
  s = run(s, W(2), { type: "join", tag: "APP" }, T0 + 4);
  const later = T0 + 4 + REQUEST_DAYS * DAY;
  assert.equal(requestOf(s, W(2), later), undefined, "lapsed");
  assert.match(refused(s, W(1), { type: "accept", wallet: W(2) }, later), /no request/);
});

test("accepting moves a wallet out of its house, handing that house on", () => {
  let s = run(emptyHouses(), W(1), approving("APP"));
  s = run(s, W(2), found("OLD"));
  s = run(s, W(3), { type: "join", tag: "OLD" }, T0 + 1);
  // W(2) heads OLD and its lock has run out by the time it asks.
  const t = T0 + LOCK_DAYS * DAY + 1;
  s = run(s, W(2), { type: "join", tag: "APP" }, t);
  s = run(s, W(1), { type: "accept", wallet: W(2) }, t + 1);
  assert.equal(currentStint(s, W(2))!.tag, "APP");
  assert.equal(s.houses.OLD!.head, W(3));
});

test("the head switches between anyone and approving; an open house lets wallets straight in", () => {
  let s = run(emptyHouses(), W(1), found("SW"));
  assert.equal(s.houses.SW!.approve, false);
  s = run(s, W(1), { type: "approve", approve: true }, T0 + 1);
  s = run(s, W(2), { type: "join", tag: "SW" }, T0 + 2);
  assert.equal(currentStint(s, W(2)), undefined);
  s = run(s, W(1), { type: "approve", approve: false }, T0 + 3);
  s = run(s, W(3), { type: "join", tag: "SW" }, T0 + 4);
  assert.equal(currentStint(s, W(3))!.tag, "SW");
  assert.match(refused(s, W(3), { type: "approve", approve: true }, T0 + 5), /head/);
  // A house from before the choice has no `approve`: anyone can join.
  const old: HousesDoc = structuredClone(s);
  delete old.houses.SW!.approve;
  delete old.requests;
  assert.equal(currentStint(run(old, W(4), { type: "join", tag: "SW" }, T0 + 6), W(4))!.tag, "SW");
});

test("a seal can be a picture from Chimi's image store, and back to a stamp", () => {
  let s = run(emptyHouses(), W(1), { ...found("PIC"), image: PIC });
  assert.equal(s.houses.PIC!.image, PIC);
  s = run(s, W(1), { type: "seal", seal: "月", ink: "indigo", image: null }, T0 + 1);
  assert.equal(s.houses.PIC!.image, undefined);
  assert.equal(s.houses.PIC!.seal, "月");
  s = run(s, W(1), { type: "seal", seal: "月", ink: "indigo", image: PIC }, T0 + 2);
  assert.equal(s.houses.PIC!.image, PIC);
  for (const bad of ["https://evil.example/x.jpg", "http://3l7nlcmj1elkwe2g.public.blob.vercel-storage.com/chimi/a.jpg", "https://x.public.blob.vercel-storage.com/other/a.jpg", "javascript:alert(1)"]) {
    assert.match(refused(s, W(1), { type: "seal", seal: "月", ink: "indigo", image: bad }, T0 + 3), /Upload the picture/);
    assert.equal(checkImage(bad) !== null, true);
  }
});

test("the new actions sign what they do", async () => {
  const key = generatePrivateKey();
  const acct = privateKeyToAccount(key);
  const actions: HouseAction[] = [
    approving("SIGN"),
    { type: "withdraw" },
    { type: "accept", wallet: W(5) },
    { type: "reject", wallet: W(5) },
    { type: "approve", approve: true },
    { type: "seal", seal: "龍", ink: "seal", image: PIC },
  ];
  const texts = actions.map((a) => houseMessage(a, acct.address, T0, ON));
  assert.match(texts[0]!, /New members: I approve each one/);
  assert.match(texts[0]!, /Picture: none/);
  assert.match(texts[2]!, new RegExp(`accept ${W(5)} into my house`));
  assert.match(texts[3]!, /turn down .* request to join my house/);
  assert.match(texts[4]!, /new members to: I approve each one/);
  assert.match(texts[5]!, new RegExp(`Picture: ${PIC.replace(/[.]/g, "\\.")}`));
  for (const message of texts) {
    const signature = await acct.signMessage({ message });
    assert.equal((await recoverMessageAddress({ message, signature })).toLowerCase(), acct.address.toLowerCase());
  }
});

// ─── a small document ────────────────────────────────────────────────────────────────────────────────────────

test("asking for what is already so leaves the document as it is", () => {
  let s = run(emptyHouses(), W(1), { ...found("SAME"), motto: "Tiles before towers." } as HouseAction);
  s = run(s, W(1), { type: "seal", seal: "月", ink: "jade", image: PIC }, T0 + 1);
  const same = (wallet: string, action: HouseAction) => assert.equal(run(s, wallet, action, T0 + 2, false), s, action.type);
  same(W(1), { type: "join", tag: "SAME" });
  same(W(1), { type: "motto", motto: " Tiles before towers. " });
  same(W(1), { type: "approve", approve: false });
  same(W(1), { type: "seal", seal: "月", ink: "jade", image: PIC });
  same(W(2), { type: "leave" });
  same(W(2), { type: "withdraw" });
  // One thing different is a change.
  assert.notEqual(run(s, W(1), { type: "seal", seal: "月", ink: "gold", image: PIC }, T0 + 2), s);
  assert.notEqual(run(s, W(1), { type: "seal", seal: "月", ink: "jade" }, T0 + 2), s);
});

test("a request to a house that has since opened to anyone can still be turned into joining", () => {
  let s = run(emptyHouses(), W(1), approving("OPN"));
  s = run(s, W(2), { type: "join", tag: "OPN" }, T0 + 1);
  s = run(s, W(1), { type: "approve", approve: false }, T0 + 2);
  s = run(s, W(2), { type: "join", tag: "OPN" }, T0 + 3);
  assert.equal(currentStint(s, W(2))!.tag, "OPN");
});

test("joining and leaving the same house all day leaves one stint, and the lock still knows where it was", () => {
  let s = run(emptyHouses(), W(1), found("LOOP"));
  s = run(s, W(9), found("ELSE"));
  let t = T0;
  let most = 0;
  for (let i = 0; i < 500; i++) {
    s = run(s, W(2), { type: "join", tag: "LOOP" }, (t += 1_000));
    s = run(s, W(2), { type: "leave" }, (t += 1_000));
    most = Math.max(most, s.stints.length);
  }
  // The two heads, the last stay, and at most one more waiting for the next write.
  assert.ok(most <= 4, `${most} stints`);
  assert.match(refused(s, W(2), { type: "join", tag: "ELSE" }, t + 1), /switch houses from/);
  assert.equal(currentStint(run(s, W(2), { type: "join", tag: "LOOP" }, t + 1), W(2))!.tag, "LOOP");
});

test("a document full of short stays from before shrinks with the next change", () => {
  let s = run(emptyHouses(), W(1), found("OLD"));
  const short = Array.from({ length: 300 }, (_, i): Stint => ({ wallet: W(2), tag: "OLD", from: T0 + i * 10, to: T0 + i * 10 + 5 }));
  // Midnight in Seoul is 15:00 UTC, three hours after T0. W(3) was in for its one millisecond; W(4) just missed it.
  const end = T0 + 3 * 3_600_000;
  const counted: Stint = { wallet: W(3), tag: "OLD", from: end, to: end + 1 };
  const missed: Stint = { wallet: W(4), tag: "OLD", from: end - 5, to: end };
  const last = [W(3), W(4)].map((wallet): Stint => ({ wallet, tag: "OLD", from: end + 2, to: end + 9 }));
  s = { ...s, stints: [...s.stints, ...short, counted, missed, ...last] };
  s = run(s, W(1), { type: "motto", motto: "Smaller." }, T0 + DAY);
  assert.deepEqual(
    s.stints.filter((x) => x.to !== null),
    [short.at(-1), counted, ...last],
  );
});

test("house scores are the same as with every stint kept", () => {
  let x = 11;
  const roll = (n: number) => {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((x / 2_147_483_648) * n);
  };
  const tags = ["AAA", "BBB", "CCC"];
  const people = Array.from({ length: 8 }, (_, i) => W(20 + i));
  let s = emptyHouses();
  tags.forEach((tag, i) => (s = run(s, W(i + 1), found(tag), T0)));
  s = run(s, W(2), { type: "approve", approve: true }, T0);
  // Every stint there ever was, written down from outside.
  const all: Stint[] = structuredClone(s.stints);
  let now = T0;
  let done = 0;
  for (let i = 0; i < 6_000; i++) {
    // Mostly minutes apart, at times days, and now and then exactly at midnight in Seoul.
    now += roll(60) === 0 ? roll(3 * DAY) : roll(40 * 60_000);
    if (roll(50) === 0) now = Math.ceil((now + 9 * 3_600_000) / DAY) * DAY - 9 * 3_600_000;
    const who = people[roll(people.length)]!;
    const heads = tags.map((_, k) => W(k + 1));
    const [wallet, action] = (
      [
        [who, { type: "join", tag: tags[roll(3)]! }],
        [who, { type: "join", tag: tags[roll(3)]! }],
        [who, { type: "leave" }],
        [heads[roll(3)]!, { type: "remove", wallet: who }],
        [heads[1]!, { type: "accept", wallet: who }],
      ] as [string, HouseAction][]
    )[roll(5)]!;
    const out = applyAction(s, wallet, action, now, { verified: true });
    if ("error" in out || out.state === s) continue;
    done++;
    s = out.state;
    for (const w of people) {
      const open = all.find((st) => st.wallet === w && st.to === null);
      const is = currentStint(s, w);
      if (open && open.from !== is?.from) open.to = now;
      if (is && open?.from !== is.from) all.push({ ...is });
    }
  }
  const book = emptyBook({ chainId: 1, factory: W(0), dailyPool: 100, creatorShare: 0.1, seasonStart: "2026-11-01" }, 0, 0);
  const everyone = [...people, W(1), W(2), W(3)];
  for (let t = T0; t < now + DAY; t += DAY) {
    book.days.push({ day: kstDay(t / 1000), points: Object.fromEntries(everyone.map((w, i) => [w, i + 1 + (t % 7)])), volume: 1, unverified: [] });
  }
  const points = summarize(book);
  const scores = scoreHouses(s, points);
  assert.deepEqual(scores, scoreHouses({ ...s, stints: all }, points));
  assert.ok(scores.every((h) => h.season > 0) && done > 1_000 && all.length > 500, `${done} changes, ${all.length} stints`);
  // At most one a day for each wallet, and its latest.
  const mostKept = Math.max(...people.map((w) => s.stints.filter((st) => st.wallet === w).length));
  assert.ok(s.stints.length < all.length - 100 && mostKept <= book.days.length + 2, `${s.stints.length} of ${all.length} kept`);
});

test("a house action's signature works once, and the public answer leaves out signing times", () => {
  const send = (doc: HousesDoc, action: HouseAction, time: number, now: number) =>
    signedOnce(doc, { wallet: W(1), time }, now, SIGNATURE_TTL_MS, (d) => run(d, W(1), action, now));
  const doc = send({ ...emptyHouses(), lastAction: { [W(5)]: T0 - 3 * SIGNATURE_TTL_MS } }, found("ONCE"), T0, T0);
  assert.ok(!("error" in doc));
  assert.deepEqual(doc.lastAction, { [W(1)]: T0 });
  const left = send(doc, { type: "leave" }, T0 + 1_000, T0 + 1_000);
  assert.ok(!("error" in left));
  assert.deepEqual(send(left, { type: "leave" }, T0 + 1_000, T0 + 2_000), { error: "That signature was already used.", status: 409 });
  assert.deepEqual(Object.keys(publicHouses(left)).sort(), ["houses", "locks", "requests", "stints", "version"]);
});

// ─── what the API passes in ──────────────────────────────────────────────────────────────────────────────────

test("a Dojang that couldn't be read is not taken for none", () => {
  const s = run(emptyHouses(), W(1), found("DOJ"));
  const unread: HouseContext = { verified: false, unknown: true };
  for (const action of [found("NEW"), { type: "join", tag: "DOJ" } as HouseAction]) {
    assert.deepEqual(applyAction(s, W(2), action, T0, unread), { error: DOJANG_UNREAD, status: 503 });
  }
});

test("a picture from another store is refused, but a house keeps the one it has", () => {
  const foreign: HouseContext = { verified: true, foreignPicture: true };
  const notOurs = { error: "Upload the picture to Chimi first.", status: 400 };
  assert.deepEqual(applyAction(emptyHouses(), W(1), { ...found("PIC"), image: PIC } as HouseAction, T0, foreign), notOurs);
  const s = run(emptyHouses(), W(1), { ...found("PIC"), image: PIC } as HouseAction);
  const other = PIC.replace("ridge", "other");
  assert.deepEqual(applyAction(s, W(1), { type: "seal", seal: "月", ink: "jade", image: other }, T0 + 1, foreign), notOurs);
  const kept = applyAction(s, W(1), { type: "seal", seal: "月", ink: "jade", image: PIC }, T0 + 1, foreign);
  assert.ok("state" in kept);
  assert.deepEqual([kept.state.houses.PIC!.image, kept.state.houses.PIC!.ink], [PIC, "jade"]);
});

test("names every object has are not houses, seals or inks", () => {
  const s = run(emptyHouses(), W(1), found("REAL"));
  for (const tag of ["constructor", "toString", "__proto__", "hasOwnProperty", ""]) {
    assert.match(refused(s, W(2), { type: "join", tag }), /doesn't exist/);
    assert.deepEqual(closeHouse(s, tag, T0), { error: "no such house", status: 404 });
    assert.equal(isLook(tag, "seal"), false);
    assert.equal(isLook("龍", tag), false);
  }
  assert.match(refused(s, W(2), { ...found("NEW"), seal: "constructor" } as unknown as HouseAction), /Pick a seal/);
});

test("the operator closes a house: everyone leaves and its requests go", () => {
  let s = run(emptyHouses(), W(1), approving("SHUT"));
  s = run(s, W(2), found("STAY"));
  s = run(s, W(3), { type: "join", tag: "SHUT" }, T0 + 1);
  s.lastAction = { [W(1)]: T0, [W(9)]: T0 - DAY };
  const before = structuredClone(s);
  const out = closeHouse(s, "SHUT", T0 + 2);
  assert.ok("state" in out);
  assert.deepEqual(s, before, "the old document is never changed");
  assert.equal(out.state.houses.SHUT!.closedAt, T0 + 2);
  assert.deepEqual(membersOf(out.state, "SHUT"), []);
  assert.deepEqual(membersOf(out.state, "STAY").map((m) => m.wallet), [W(2)]);
  assert.deepEqual([out.state.requests, out.state.lastAction], [[], { [W(1)]: T0 }]);
  assert.deepEqual(settledAsks(s, out.state).map((x) => x.head), [W(1)]);
  assert.deepEqual(closeHouse(out.state, "SHUT", T0 + 3), { error: "no such house", status: 404 });
});

// ─── who hears about a request ───────────────────────────────────────────────────────────────────────────────

test("the head's notice goes once the request is settled, however it is", () => {
  let s = run(emptyHouses(), W(1), approving("AAA"));
  s = run(s, W(2), approving("BBB"));
  s = run(s, W(3), { type: "join", tag: "AAA" }, T0 + 1);
  s = run(s, W(4), { type: "join", tag: "AAA" }, T0 + 2);
  // The key says the house and the wallet; notices from before that ended in the time.
  const gone = [{ head: W(1), keys: [askedKey("AAA", W(3)), `${askedKey("AAA", W(3))}:${T0 + 1}`] }];
  const after = (wallet: string, action: HouseAction, now = T0 + 5) => settledAsks(s, run(s, wallet, action, now));
  assert.equal(askedKey("AAA", W(3)), `house:ask:AAA:${W(3)}`);
  assert.deepEqual(after(W(1), { type: "accept", wallet: W(3) }), gone);
  assert.deepEqual(after(W(1), { type: "reject", wallet: W(3) }), gone);
  assert.deepEqual(after(W(3), { type: "withdraw" }), gone);
  assert.deepEqual(after(W(3), { type: "join", tag: "BBB" }), gone, "asking another house replaces it");
  assert.deepEqual(after(W(3), found("OWN")), gone);
  assert.deepEqual(after(W(2), { type: "motto", motto: "Later." }, T0 + 1 + REQUEST_DAYS * DAY), gone, "lapsed");
  assert.deepEqual(after(W(1), { type: "motto", motto: "Hi." }), [], "both still waiting");
  assert.deepEqual(after(W(5), { type: "join", tag: "AAA" }), []);
  // The head leaves: both requests are the next head's to answer.
  s = run(s, W(1), { type: "accept", wallet: W(4) }, T0 + 6);
  assert.deepEqual(after(W(1), { type: "leave" }, T0 + 7), gone);
});

test("the wallet that asked can tell its request is over, but not when it got in or is still waiting", () => {
  let s = run(emptyHouses(), W(1), approving("ASK"));
  s = run(s, W(2), { type: "join", tag: "ASK" }, T0 + 1);
  const asked = { at: requestOf(s, W(2), T0 + 2)!.at };
  assert.equal(requestEnded(s, W(2), asked, T0 + 2), false);
  assert.equal(requestEnded(run(s, W(1), { type: "reject", wallet: W(2) }, T0 + 3), W(2), asked, T0 + 4), true);
  assert.equal(requestEnded(s, W(2), asked, T0 + 1 + REQUEST_DAYS * DAY), true, "lapsed");
  let inside = run(s, W(1), { type: "accept", wallet: W(2) }, T0 + 3);
  assert.equal(requestEnded(inside, W(2), asked, T0 + 4), false);
  inside = run(inside, W(2), { type: "leave" }, T0 + 5);
  assert.equal(requestEnded(inside, W(2), asked, T0 + 6), false, "it got in, and left since");
});
