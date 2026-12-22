// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  contactKind,
  CSV_HEADER,
  csvRow,
  goneName,
  leadName,
  listRows,
  ordinal,
  PERKS,
  PLACE_AGAIN_MS,
  placeAgain,
  readContact,
  readSaved,
  shareText,
  shortEmail,
  withJoined,
  withName,
  withoutName,
  type Joined,
  type Kept,
} from "../src/lib/chimi/waitlist-rules.ts";

const wallet = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
/** What Redis does with a sorted set: by score, then by the bytes of the member. */
const asRedisSorts = (line: Kept[]) => [...line].sort((a, b) => a[1] - b[1] || Buffer.compare(Buffer.from(a[0]), Buffer.from(b[0])));

test("a wallet address joins as itself, lowercase", () => {
  assert.deepEqual(readContact("  0xABCDEF0123456789abcdef0123456789ABCDEF01 "), { kind: "wallet", value: "0xabcdef0123456789abcdef0123456789abcdef01" });
});

test("an email joins lowercase and trimmed", () => {
  assert.deepEqual(readContact(" Jin.Park+chimi@Gmail.com\n"), { kind: "email", value: "jin.park+chimi@gmail.com" });
  assert.deepEqual(readContact("a@b.co.kr"), { kind: "email", value: "a@b.co.kr" });
});

test("anything else is turned away", () => {
  for (const bad of [
    "",
    "   ",
    "0x123",
    "0xABCDEF0123456789abcdef0123456789ABCDEF0",
    "0xZZCDEF0123456789abcdef0123456789ABCDEF01",
    "chimi.club",
    "@chimi_giwa",
    "jin@",
    "jin@gmail",
    "jin@gmail.c",
    "jin @gmail.com",
    "jin@@gmail.com",
    "jin@-gmail.com",
    "jin@gmail..com",
    '"jin"@gmail.com',
    "jin,park@gmail.com",
    "=cmd@gmail.com",
    "+1@gmail.com",
    "jin@gmail.com,other@gmail.com",
    `${"a".repeat(65)}@gmail.com`,
    `a@${"b".repeat(250)}.com`,
  ]) {
    assert.equal(readContact(bad), null, bad);
  }
});

test("a name on the list reads back as a wallet or an email", () => {
  assert.equal(contactKind("0xabcdef0123456789abcdef0123456789abcdef01"), "wallet");
  assert.equal(contactKind("jin@gmail.com"), "email");
});

test("places read as ordinals", () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111, 112, 1000].map(ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "101st", "111th", "112th", "1000th"]);
});

test("the share text rounds the place up to the next hundred and never gives it away", () => {
  assert.match(shareText(1), /one of the first 100 through the gate/);
  assert.match(shareText(100), /one of the first 100 /);
  assert.match(shareText(101), /one of the first 200 /);
  const text = shareText(1234);
  assert.match(text, /one of the first 1,300 /);
  assert.doesNotMatch(text, /1,?234/);
  assert.ok(text.length < 250);
});

test("without a place the share text has no number", () => {
  assert.match(shareText(null), /^I'm on the Chimi mainnet waitlist\./);
  assert.doesNotMatch(shareText(null), /\d/);
});

test("a name joins once, at the end of the line", () => {
  const line = withName([[wallet(1), 10]], wallet(2), 20);
  assert.deepEqual(line, [
    [wallet(1), 10],
    [wallet(2), 20],
  ]);
  assert.equal(withName(line!, wallet(1), 30), null);
});

test("a wallet hears its place again for two minutes after joining, and not after that", () => {
  const line: Kept[] = [["0xa", 1_000], ["0xb", 5_000], ["0xc", 6_000]];
  assert.deepEqual(placeAgain(line, "0xb", 5_000), { position: 2, at: 5_000 });
  assert.deepEqual(placeAgain(line, "0xb", 5_000 + PLACE_AGAIN_MS), { position: 2, at: 5_000 }, "its place, not the end of the line");
  assert.equal(placeAgain(line, "0xb", 5_001 + PLACE_AGAIN_MS), null);
  assert.deepEqual(placeAgain(line, "0xb", 4_000), { position: 2, at: 5_000 }, "it was timed just after the one ahead");
  assert.equal(placeAgain(line, "0xd", 5_000), null);
});

test("a name timed at or before the last one still goes behind it", () => {
  for (const at of [10, 4]) {
    const line = withName([[wallet(5), 10]], wallet(3), at)!;
    assert.deepEqual(line, [
      [wallet(5), 10],
      [wallet(3), 11],
    ]);
    assert.deepEqual(asRedisSorts(line), line);
  }
});

test("taking a name off moves nobody, whoever goes and in whatever order", () => {
  // Three in one millisecond, one of them an email from when emails stood in the line, and two on their own.
  const start = asRedisSorts([
    [wallet(1), 10],
    [wallet(0xa1), 20],
    [wallet(0xa2), 20],
    ["jin@gmail.com", 20],
    [wallet(9), 30],
  ]);
  const everyOrder = (names: string[]): string[][] => (names.length === 0 ? [[]] : names.flatMap((n) => everyOrder(names.filter((o) => o !== n)).map((rest) => [n, ...rest])));
  for (const order of everyOrder(start.map(([name]) => name))) {
    let line = start;
    order.forEach((contact, i) => {
      line = withoutName(line, contact, `id-${i}`)!;
      assert.deepEqual(asRedisSorts(line), line, `sorts where it stood: ${order.join(" ")}`);
      const left = new Map(line.map(([name], place) => [name, place]));
      start.forEach(([name], place) => {
        if (order.indexOf(name) > i) assert.equal(left.get(name), place, `${name} kept its place`);
        else assert.ok(!left.has(name), `${name} is gone`);
      });
    });
    assert.deepEqual(listRows(line, []), []);
  }
});

test("a name that isn't in the line can't be taken off it", () => {
  assert.equal(withoutName([[wallet(1), 10]], wallet(2), "id"), null);
});

test("what stands in for a name says nothing of it, and is worked out from the one ahead alone", () => {
  assert.equal(goneName([[wallet(1), 10], ["jin@gmail.com", 20]], "jin@gmail.com", "id"), "!removed:id");
  assert.equal(goneName([["jin@gmail.com", 20]], "jin@gmail.com", "id"), "!removed:id");
  // The same millisecond: just enough of it to stay behind the one ahead.
  assert.equal(goneName([["jia@gmail.com", 20], ["jin@gmail.com", 20]], "jin@gmail.com", "id"), "jin!removed:id");
  assert.equal(goneName([], wallet(1), "id"), "!removed:id");
  assert.equal(readContact("!removed:id"), null);
});

test("the list to read has the line with places and the new emails without, oldest first", () => {
  const line: Kept[] = [
    [wallet(1), 10],
    ["old@gmail.com", 20],
    ["!removed:id", 30],
    [wallet(2), 50],
  ];
  const emails: Kept[] = [
    ["new@gmail.com", 40],
    ["old@gmail.com", 60],
  ];
  assert.deepEqual(listRows(line, emails), [
    { contact: wallet(1), kind: "wallet", position: 1, at: 10 },
    { contact: "old@gmail.com", kind: "email", position: 2, at: 20 },
    { contact: "new@gmail.com", kind: "email", position: null, at: 40 },
    { contact: wallet(2), kind: "wallet", position: 4, at: 50 },
  ]);
});

test("the read-out row is the email or wallet, which it is, place, ISO time", () => {
  assert.equal(CSV_HEADER, "contact,kind,position,joined_at");
  assert.equal(csvRow({ contact: wallet(1), kind: "wallet", position: 7, at: Date.UTC(2026, 10, 21) }), `${wallet(1)},wallet,7,2026-11-21T00:00:00.000Z`);
  assert.equal(csvRow({ contact: "jin@gmail.com", kind: "email", position: null, at: Date.UTC(2026, 11, 9) }), "jin@gmail.com,email,,2026-12-09T00:00:00.000Z");
});

test("a browser that saved one name with its place still reads it", () => {
  const old = { contact: wallet(1), kind: "wallet", entry: { position: 12, at: 10 } };
  assert.deepEqual(readSaved(old), [old]);
  const email = { contact: "jin@gmail.com", kind: "email", entry: { position: 3, at: 10 } };
  assert.deepEqual(readSaved(email), [email]);
});

test("what a browser saves now reads back, and anything broken is left out", () => {
  const mine: Joined[] = [
    { contact: wallet(1), kind: "wallet", entry: { position: 12, at: 10 } },
    { contact: "jin@gmail.com", kind: "email", entry: null },
  ];
  assert.deepEqual(readSaved(JSON.parse(JSON.stringify(mine))), mine);
  assert.deepEqual(readSaved(null), []);
  assert.deepEqual(readSaved("jin@gmail.com"), []);
  assert.deepEqual(readSaved([null, 7, {}, { contact: "nope" }, { contact: wallet(2), entry: { position: "1" } }]), [{ contact: wallet(2), kind: "wallet", entry: null }]);
});

test("adding an email keeps the wallet's place, and joining again keeps the place already saved", () => {
  const first: Joined = { contact: wallet(1), kind: "wallet", entry: { position: 12, at: 10 } };
  const email: Joined = { contact: "jin@gmail.com", kind: "email", entry: null };
  const both = withJoined([first], email);
  assert.deepEqual(both, [first, email]);
  assert.deepEqual(withJoined(both, { ...first, entry: null }), [email, first]);
  // Another wallet takes over from the first, with its own place or none.
  assert.deepEqual(withJoined(both, { contact: wallet(2), kind: "wallet", entry: null }), [email, { contact: wallet(2), kind: "wallet", entry: null }]);
});

test("the page leads with the wallet, and with a place over none", () => {
  const saved: Joined = { contact: wallet(1), kind: "wallet", entry: { position: 12, at: 10 } };
  const email: Joined = { contact: "jin@gmail.com", kind: "email", entry: null };
  const early: Joined = { ...email, entry: { position: 3, at: 5 } };
  assert.equal(leadName([], null), null);
  assert.deepEqual(leadName([email], null), email);
  assert.deepEqual(leadName([email, saved], wallet(2)), saved);
  // Listed, but this browser was never told its place.
  assert.deepEqual(leadName([email], wallet(2)), { contact: wallet(2), kind: "wallet", entry: null });
  assert.deepEqual(leadName([early], wallet(2)), early);
  assert.deepEqual(leadName([early, saved], null), saved);
});

test("an email shows shortened", () => {
  assert.equal(shortEmail("park.jin@example.com"), "p•••@example.com");
  assert.equal(shortEmail("a@b.co.kr"), "a•••@b.co.kr");
});

test("perks are listed", () => {
  assert.ok(PERKS.length > 0);
  for (const p of PERKS) assert.ok(p.title && p.body);
});
