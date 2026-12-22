import assert from "node:assert/strict";
import { test } from "node:test";
import { PROFILE_LIMITS, cleanProfile, signedTimeProblem, tokenRegisterMessage, type TokenProfile } from "../src/lib/chimi/profile.ts";
import { commentMessage, likePassMessage } from "../src/lib/chimi/comment-rules.ts";
import { followMessage } from "../src/lib/chimi/follow-rules.ts";
import { houseMessage } from "../src/lib/chimi/house-rules.ts";
import { SITE, signedOnLines } from "../src/lib/chimi/signed-on-rules.ts";
import { streamMessage } from "../src/lib/chimi/stream-rules.ts";

const TESTNET = { site: SITE, network: "GIWA Sepolia", chainId: 91342 };
const MAINNET = { site: SITE, network: "GIWA", chainId: 1 };
const A = "0x00000000000000000000000000000000000000a1";
const COIN = "0x00000000000000000000000000000000000000c0";
const NOW = 1_797_900_000_000;

const profile = (over: Record<string, string> = {}) => {
  const out = cleanProfile({ website: "https://river.example", twitter: "river", telegram: "riverchat", imageUrl: "https://pics.example/a.jpg", description: "A river.", ...over });
  if ("error" in out) throw new Error(out.error);
  return out.profile;
};
const all = (on: typeof TESTNET) => [
  followMessage({ type: "follow", wallet: COIN }, A, NOW, on),
  commentMessage({ type: "post", text: "gm" }, COIN, A, NOW, on),
  likePassMessage(A, NOW, on),
  houseMessage({ type: "leave" }, A, NOW, on),
  streamMessage({ type: "remove" }, COIN, A, NOW, on),
  tokenRegisterMessage({ token: COIN, profile: profile(), nonce: "a".repeat(32), timestamp: NOW, on }),
];

test("every signed message names the site and the network", () => {
  for (const text of all(TESTNET)) assert.ok(text.includes(signedOnLines(TESTNET)), text);
  assert.match(signedOnLines(TESTNET), /^Site: www\.chimi\.club\nNetwork: GIWA Sepolia \(91342\)$/);
});

test("a signature for one network is not one for another", () => {
  all(TESTNET).forEach((text, i) => assert.notEqual(text, all(MAINNET)[i]));
});

test("a creator sees the links they are signing for", () => {
  const text = tokenRegisterMessage({ token: COIN, profile: profile({ telegram: "" }), nonce: "a".repeat(32), timestamp: NOW, on: TESTNET });
  assert.match(text, /\nWebsite: "https:\/\/river\.example"\n/);
  assert.match(text, /\nX: "river"\nTelegram: none\n/);
});

test("a line break in a description can't pass for a line of the message", () => {
  const text = tokenRegisterMessage({ token: COIN, profile: profile({ description: "hi\nWebsite: \"https://other.example\"" }), nonce: "a".repeat(32), timestamp: NOW, on: TESTNET });
  assert.equal(text.split("\n").filter((l) => l.startsWith("Website:")).length, 1);
});

/** What the page signs, and what the server rebuilds from the JSON the page then sends it. */
function bothSides(typed: TokenProfile) {
  const message = (p: TokenProfile) => {
    const out = cleanProfile(p);
    if ("error" in out) throw new Error(out.error);
    return { sent: out.profile, text: tokenRegisterMessage({ token: COIN, profile: out.profile, nonce: "a".repeat(32), timestamp: NOW, on: TESTNET }) };
  };
  const page = message(typed);
  const server = message(JSON.parse(JSON.stringify({ token: COIN, ...page.sent, timestamp: NOW })) as TokenProfile);
  return { page: page.text, server: server.text, sent: page.sent };
}

test("the server rebuilds exactly what the page signed, whatever was typed", () => {
  const typed: TokenProfile[] = [
    {},
    { description: "", imageUrl: "", twitter: "", telegram: "", website: "" },
    { description: "두 줄\n둘째 줄\r\n\tthird \u2028 \u0000 \"quoted\" \\ back", website: "https://강아지.example/길?a=1&b=<c>" },
    { description: "  spaces around \n" },
    { twitter: "@river" },
    { twitter: "@@river" },
    { twitter: " @ river " },
    { website: `https://a.example/${"x".repeat(PROFILE_LIMITS.website - 19)} tail past the cut` },
    { telegram: `${"t".repeat(PROFILE_LIMITS.handle - 1)} tail past the cut` },
    { twitter: `@${"t".repeat(PROFILE_LIMITS.handle - 1)} tail past the cut` },
    { description: `${"d".repeat(PROFILE_LIMITS.description - 1)}🐕 past the cut` },
    { description: `${"d".repeat(PROFILE_LIMITS.description - 2)} 🐕 past the cut` },
    { description: "half an emoji \ud83d" },
    { description: "half \ud83d \ud83d" },
  ];
  for (const t of typed) {
    const { page, server } = bothSides(t);
    assert.equal(server, page, JSON.stringify(t));
  }
});

test("a cut never leaves half an emoji behind, and an emoji that fits stays", () => {
  assert.equal(bothSides({ description: `${"d".repeat(PROFILE_LIMITS.description - 1)}🐕` }).sent.description, "d".repeat(PROFILE_LIMITS.description - 1));
  assert.equal(bothSides({ description: "good dog 🐕" }).sent.description, "good dog 🐕");
});

test("the signed time is a whole number of milliseconds, within ten minutes", () => {
  assert.equal(signedTimeProblem(NOW, NOW + 1_000), undefined);
  assert.match(signedTimeProblem(NOW - 11 * 60_000, NOW)!, /expired/);
  assert.match(signedTimeProblem(NOW + 11 * 60_000, NOW)!, /expired/);
  for (const t of [NOW + 0.5, String(NOW), null, undefined, Number.NaN, Number.POSITIVE_INFINITY, true, [NOW]]) assert.equal(signedTimeProblem(t, NOW), "invalid timestamp", String(t));
});
