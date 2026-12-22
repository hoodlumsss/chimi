// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_FOLLOWING,
  NEED_DOJANG,
  SIGNATURE_TTL_MS,
  applyFollow,
  emptyFollows,
  followMessage,
  followerCounts,
  followersOf,
  followingOf,
  isFollowing,
  publicFollows,
  type FollowsDoc,
} from "../src/lib/chimi/follow-rules.ts";
import { DOJANG_UNREAD } from "../src/lib/chimi/known-profile-rules.ts";
import { signedOnce } from "../src/lib/chimi/last-action-rules.ts";

const ON = { site: "www.chimi.club", network: "GIWA Sepolia", chainId: 91342 };

const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";
const C = "0x00000000000000000000000000000000000000c3";
const yes = { verified: true };
const no = { verified: false };

function ok(out: ReturnType<typeof applyFollow>): FollowsDoc {
  assert.ok("state" in out, "error" in out ? out.error : "");
  return out.state;
}

function refused(out: ReturnType<typeof applyFollow>, status: number) {
  assert.ok("error" in out, "expected a refusal");
  assert.equal(out.status, status);
  return out.error;
}

test("following adds the newest wallet first and shows up as a follower", () => {
  let s = emptyFollows();
  s = ok(applyFollow(s, A, { type: "follow", wallet: B }, yes));
  s = ok(applyFollow(s, A, { type: "follow", wallet: C }, yes));
  s = ok(applyFollow(s, B, { type: "follow", wallet: C }, yes));
  assert.deepEqual(followingOf(s, A), [C, B]);
  assert.deepEqual(followersOf(s, C).sort(), [A, B]);
  assert.deepEqual(followersOf(s, A), []);
  assert.ok(isFollowing(s, A, B));
  assert.ok(!isFollowing(s, B, A));
  assert.deepEqual([...followerCounts(s)].sort(), [
    [B, 1],
    [C, 2],
  ]);
});

test("addresses are matched whatever their capitals", () => {
  const upper = (w: string) => `0x${w.slice(2).toUpperCase()}`;
  const s = ok(applyFollow(emptyFollows(), upper(A), { type: "follow", wallet: upper(B) }, yes));
  assert.deepEqual(s.following, { [A]: [B] });
  assert.ok(isFollowing(s, upper(A), upper(B)));
  assert.deepEqual(followersOf(s, upper(B)), [A]);
});

test("only a wallet with a Dojang can follow, but anyone can stop", () => {
  assert.equal(refused(applyFollow(emptyFollows(), A, { type: "follow", wallet: B }, no), 403), NEED_DOJANG);
  const s = ok(applyFollow(emptyFollows(), A, { type: "follow", wallet: B }, yes));
  // The Dojang has since gone: unfollowing still works.
  assert.deepEqual(ok(applyFollow(s, A, { type: "unfollow", wallet: B }, no)).following, {});
});

test("a wallet can't follow itself, and following twice changes nothing", () => {
  refused(applyFollow(emptyFollows(), A, { type: "follow", wallet: A }, yes), 400);
  const once = ok(applyFollow(emptyFollows(), A, { type: "follow", wallet: B }, yes));
  // Already following: fine even without a Dojang now, because nothing changes.
  assert.equal(ok(applyFollow(once, A, { type: "follow", wallet: B }, no)), once, "the same document: nothing to write");
});

test("a Dojang that couldn't be read is not taken for none", () => {
  const unread = { verified: false, unknown: true };
  assert.equal(refused(applyFollow(emptyFollows(), A, { type: "follow", wallet: B }, unread), 503), DOJANG_UNREAD);
  const s = ok(applyFollow(emptyFollows(), A, { type: "follow", wallet: B }, { verified: true, unknown: false }));
  assert.equal(ok(applyFollow(s, A, { type: "follow", wallet: B }, unread)), s, "nothing to check when nothing changes");
  assert.deepEqual(ok(applyFollow(s, A, { type: "unfollow", wallet: B }, unread)).following, {});
});

test("the public answer leaves out when each wallet last signed", () => {
  const doc = { ...ok(applyFollow(emptyFollows(), A, { type: "follow", wallet: B }, yes)), lastAction: { [A]: 1 } };
  assert.deepEqual(publicFollows(doc), { version: 1, following: { [A]: [B] } });
  assert.deepEqual(doc.lastAction, { [A]: 1 });
});

test("a follow taken back can't be sent again, and old signing times go from the document", () => {
  const T0 = Date.UTC(2026, 11, 1);
  const old = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`0x${i}`, T0 - 3 * SIGNATURE_TTL_MS]));
  const send = (doc: FollowsDoc, type: "follow" | "unfollow", time: number, now: number) =>
    signedOnce(doc, { wallet: A, time }, now, SIGNATURE_TTL_MS, (d) => ok(applyFollow(d, A, { type, wallet: B }, yes)));
  const followed = send({ ...emptyFollows(), lastAction: old }, "follow", T0, T0);
  assert.ok(!("error" in followed));
  assert.deepEqual(followed.lastAction, { [A]: T0 });
  const stopped = send(followed, "unfollow", T0 + 1_000, T0 + 1_000);
  assert.ok(!("error" in stopped));
  assert.deepEqual(send(stopped, "follow", T0, T0 + 2_000), { error: "That signature was already used.", status: 409 });
});

test("unfollowing someone you don't follow is not an error, and an empty list is dropped", () => {
  const s = ok(applyFollow(emptyFollows(), A, { type: "follow", wallet: B }, yes));
  assert.equal(ok(applyFollow(s, A, { type: "unfollow", wallet: C }, yes)), s, "the same document: nothing to write");
  assert.equal(ok(applyFollow(s, C, { type: "unfollow", wallet: B }, yes)), s);
  assert.deepEqual(ok(applyFollow(s, A, { type: "unfollow", wallet: B }, yes)).following, {});
});

test("there is a limit to how many wallets one can follow", () => {
  let s = emptyFollows();
  const wallet = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
  for (let n = 1; n <= MAX_FOLLOWING; n++) s = ok(applyFollow(s, A, { type: "follow", wallet: wallet(n) }, yes));
  assert.equal(followingOf(s, A).length, MAX_FOLLOWING);
  refused(applyFollow(s, A, { type: "follow", wallet: wallet(MAX_FOLLOWING + 1) }, yes), 409);
  // Room again after dropping one.
  s = ok(applyFollow(s, A, { type: "unfollow", wallet: wallet(1) }, yes));
  ok(applyFollow(s, A, { type: "follow", wallet: wallet(MAX_FOLLOWING + 1) }, yes));
});

test("anything that isn't an address is refused, and the old state is never changed", () => {
  const s = ok(applyFollow(emptyFollows(), A, { type: "follow", wallet: B }, yes));
  const before = structuredClone(s);
  refused(applyFollow(s, A, { type: "follow", wallet: "minjun.up.id" }, yes), 400);
  refused(applyFollow(s, "0x123", { type: "follow", wallet: B }, yes), 400);
  ok(applyFollow(s, A, { type: "follow", wallet: C }, yes));
  ok(applyFollow(s, A, { type: "unfollow", wallet: B }, yes));
  assert.deepEqual(s, before);
});

test("the signed message names the action, both wallets and the time", () => {
  const time = Date.UTC(2026, 10, 10, 12, 0, 0);
  assert.equal(
    followMessage({ type: "follow", wallet: `0x${B.slice(2).toUpperCase()}` }, A, time, ON),
    `Chimi follows: follow ${B}\n\nSite: www.chimi.club\nNetwork: GIWA Sepolia (91342)\nWallet: ${A}\nTime: 2026-11-10T12:00:00.000Z`,
  );
  assert.match(followMessage({ type: "unfollow", wallet: B }, A, time, ON), /^Chimi follows: stop following 0x0+b2\n/);
  // Following and unfollowing the same wallet at the same moment sign different text.
  assert.notEqual(followMessage({ type: "follow", wallet: B }, A, time, ON), followMessage({ type: "unfollow", wallet: B }, A, time, ON));
});
