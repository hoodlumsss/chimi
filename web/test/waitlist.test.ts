// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { contactKind, CSV_HEADER, csvRow, ordinal, PERKS, readContact, shareText } from "../src/lib/chimi/waitlist-rules.ts";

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

test("the share text carries the place and stays within a post", () => {
  const text = shareText(1234);
  assert.match(text, /1234th through the gate/);
  assert.ok(text.length < 250);
});

test("the read-out row is the email or wallet, which it is, place, ISO time", () => {
  assert.equal(CSV_HEADER, "contact,kind,position,joined_at");
  assert.equal(csvRow("0xAbC0000000000000000000000000000000000001", 7, Date.UTC(2026, 10, 21)), "0xabc0000000000000000000000000000000000001,wallet,7,2026-11-21T00:00:00.000Z");
  assert.equal(csvRow("jin@gmail.com", 8, Date.UTC(2026, 11, 9)), "jin@gmail.com,email,8,2026-12-09T00:00:00.000Z");
});

test("perks are listed", () => {
  assert.ok(PERKS.length > 0);
  for (const p of PERKS) assert.ok(p.title && p.body);
});
