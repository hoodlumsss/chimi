// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_FROM_ONE,
  MAX_INBOX,
  addToInbox,
  coinsIn,
  dropFromInbox,
  emptyInbox,
  inboxFor,
  isShown,
  likeKey,
  rowsOf,
  snippet,
  tipItem,
  unreadCount,
  withComments,
  type InboxItem,
} from "../src/lib/chimi/inbox-rules.ts";

const ME = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";
const C = "0x00000000000000000000000000000000000000c3";
const COIN = "0xC0ffee0000000000000000000000000000000001";
const coin = COIN.toLowerCase();
const T0 = Date.UTC(2026, 10, 15, 12, 0, 0);

const follow = (from: string, time = T0): InboxItem => ({ kind: "follow", key: `follow:${from}`, time, from });

test("an inbox keeps what others did, oldest first, and never what you did yourself", () => {
  let box = emptyInbox(ME.toUpperCase().replace("0X", "0x"));
  assert.equal(box.wallet, ME);
  box = addToInbox(box, [follow(B, T0 + 2_000), follow(C, T0 + 1_000)])!;
  assert.deepEqual(
    box.items.map((i) => i.from),
    [C, B],
  );
  assert.equal(addToInbox(box, [follow(ME)]), null, "nothing you do lands in your own inbox");
  assert.equal(addToInbox(box, [follow(B, T0 + 9_000)]), null, "following again after unfollowing is not news twice");
  assert.equal(addToInbox(box, []), null);
});

test("an inbox holds only its latest items, and the old one is never changed", () => {
  let box = emptyInbox(ME);
  const many = Array.from({ length: MAX_INBOX + 7 }, (_, n) => follow(`0x${(n + 1000).toString(16).padStart(40, "0")}`, T0 + n));
  box = addToInbox(box, many)!;
  assert.equal(box.items.length, MAX_INBOX);
  assert.equal(box.items[0]!.time, T0 + 7);
  const before = structuredClone(box);
  addToInbox(box, [follow(B, T0 + 999_999)]);
  assert.deepEqual(box, before);
});

test("what is unread is whatever came after the last look", () => {
  const items = [follow(B, T0), follow(C, T0 + 5_000)];
  assert.equal(unreadCount(items, 0), 2);
  assert.equal(unreadCount(items, T0), 1);
  assert.equal(unreadCount(items, T0 + 5_000), 0);
});

test("likes of one comment read as one line, newest first with everything else", () => {
  const like = (from: string, time: number): InboxItem => ({ kind: "like", key: `like:${coin}:c1:${from}`, time, from, token: coin, comment: "c1", text: "gm" });
  const rows = rowsOf([
    like(B, T0 + 1_000),
    { kind: "reply", key: `reply:${coin}:c2`, time: T0 + 2_000, from: C, token: coin, comment: "c2", text: "hello" },
    like(C, T0 + 3_000),
    { kind: "led", key: `led:${coin}:${B}:1`, time: T0 + 500, from: B, token: coin, eth: 0.05 },
  ]);
  assert.deepEqual(
    rows.map((r) => [r.kind, r.from, r.time]),
    [
      ["like", [C, B], T0 + 3_000],
      ["reply", [C], T0 + 2_000],
      ["led", [B], T0 + 500],
    ],
  );
  assert.equal(rows[0]!.text, "gm");
  assert.equal(rows[2]!.eth, 0.05);
});

test("a comment action tells the right wallets", () => {
  const mine = { id: "c1", wallet: ME, text: "is the pool locked?" };
  const answer = { id: "c2", wallet: B, text: "yes, for 100 years" };
  // An answer to my comment: I hear of it.
  assert.deepEqual(inboxFor({ type: "reply", comment: answer, parent: mine, root: mine }, COIN, C, T0), [
    { wallet: ME, item: { kind: "reply", key: `reply:${coin}:c2`, time: T0, from: B, token: coin, comment: "c2" } },
  ]);
  // An answer to an answer in my thread: the wallet answered hears of it, and so do I, who started the thread.
  const deeper = inboxFor({ type: "reply", comment: { id: "c3", wallet: C, text: "thanks" }, parent: answer, root: mine }, COIN, C, T0);
  assert.deepEqual(
    deeper.map((n) => [n.wallet, n.item.kind === "reply" && n.item.thread]),
    [
      [B, undefined],
      [ME, true],
    ],
  );
  assert.equal(rowsOf(deeper.map((n) => n.item))[0]!.kind, "reply");
  assert.equal(rowsOf([deeper[1]!.item])[0]!.thread, true);
  // A like tells the comment's author; a new thread tells the coin's creator.
  assert.deepEqual(
    inboxFor({ type: "like", comment: mine, by: B }, COIN, C, T0).map((n) => [n.wallet, n.item.kind, n.item.key]),
    [[ME, "like", likeKey(COIN, "c1", B)]],
  );
  assert.deepEqual(
    inboxFor({ type: "comment", comment: answer }, COIN, ME.toUpperCase().replace("0X", "0x"), T0).map((n) => [n.wallet, n.item.kind]),
    [[ME, "comment"]],
  );
  assert.deepEqual(inboxFor({ type: "comment", comment: answer }, COIN, undefined, T0), []);
});

test("a quoted comment is one line and not too long", () => {
  assert.equal(snippet("  two\n\nlines  here "), "two lines here");
  const long = snippet("word ".repeat(80), 20);
  assert.equal([...long].length <= 20, true);
  assert.ok(long.endsWith("…"));
  assert.equal(snippet("🙂".repeat(30), 10), "🙂".repeat(9) + "…");
});

test("a house notice sent again replaces the old one, and notices can be taken back", () => {
  const ask = (time: number) => ({ kind: "house" as const, key: `house:ask:RIV:${B}`, time, from: B, tag: "RIV", what: "asked" as const });
  let box = addToInbox(emptyInbox(ME), [ask(T0), follow(C, T0 + 1)])!;
  box = addToInbox(box, [ask(T0 + 5_000)])!;
  assert.deepEqual(box.items.map((i) => [i.kind, i.time]), [["follow", T0 + 1], ["house", T0 + 5_000]]);
  const dropped = dropFromInbox(box, [ask(0).key])!;
  assert.deepEqual(dropped.items.map((i) => i.kind), ["follow"]);
  assert.equal(dropFromInbox(dropped, [ask(0).key]), null, "nothing to write when it is already gone");
});

/** An inbox from before, with the words of the comments kept in it. */
const old = () => ({
  ...emptyInbox(ME),
  items: [
    { kind: "reply", key: `reply:${coin}:c2`, time: T0, from: B, token: coin, comment: "c2", text: "kept long ago" },
    { kind: "like", key: likeKey(coin, "c1", C), time: T0 + 1, from: C, token: coin, comment: "c1", text: "kept long ago" },
    { kind: "comment", key: `comment:${coin}:c3`, time: T0 + 2, from: C, token: coin, comment: "c3", text: "kept long ago" },
    { kind: "tip", key: "tip:0xab:1", time: T0 + 3, from: B, token: coin, eth: 0.01, text: "great stream" },
  ] as InboxItem[],
});

test("no comment's words are kept in an inbox, and old ones go when it is next written", () => {
  const said = { id: "c9", wallet: B, text: "take this back later" };
  const mine = { id: "c1", wallet: ME, text: "take this back later" };
  const notes = [
    ...inboxFor({ type: "reply", comment: said, parent: mine, root: mine }, COIN, C, T0),
    ...inboxFor({ type: "comment", comment: said }, COIN, ME, T0),
    ...inboxFor({ type: "like", comment: mine, by: C }, COIN, C, T0),
  ];
  assert.equal(notes.length, 3);
  assert.ok(!JSON.stringify(addToInbox(emptyInbox(ME), notes.map((n) => n.item))).includes("take this back"));
  for (const written of [addToInbox(old(), [follow(B, T0 + 9)])!, dropFromInbox(old(), [likeKey(coin, "c1", C)])!]) {
    assert.ok(!JSON.stringify(written).includes("kept long ago"));
    // A tip's message is on the chain for good, so it stays.
    assert.ok(JSON.stringify(written).includes("great stream"));
  }
});

test("an inbox shows what its comments say now, and nothing of the ones that are gone", () => {
  const box = [...old().items, follow(B, T0 + 4)];
  assert.deepEqual(coinsIn(box), [coin]);
  assert.deepEqual(coinsIn([follow(B)]), []);
  const all = { items: [{ id: "c1", text: "mine" }, { id: "c2", text: "an  answer" }, { id: "c3", text: "hello" }], likes: { c1: [C] } };
  const shown = (doc: object | null) => withComments(box, new Map([[coin, doc as typeof all | null]]));
  assert.deepEqual(
    shown(all).map((i) => ["text" in i ? i.text : undefined, i.kind]),
    [["an answer", "reply"], ["mine", "like"], ["hello", "comment"], ["great stream", "tip"], [undefined, "follow"]],
  );
  // The answer was deleted: its line is gone, and it no longer counts as unread.
  const after = shown({ ...all, items: all.items.filter((c) => c.id !== "c2") });
  assert.deepEqual(after.map((i) => i.kind), ["like", "comment", "tip", "follow"]);
  assert.equal(unreadCount(after, 0), 4);
  // A like that was taken back is no longer said either.
  assert.deepEqual(shown({ ...all, likes: {} }).map((i) => i.kind), ["reply", "comment", "tip", "follow"]);
  // Comments that are missing or broken show nothing about themselves, least of all the words kept long ago.
  for (const doc of [null, {}, { items: "?" }]) assert.deepEqual(shown(doc).map((i) => i.kind), ["tip", "follow"]);
  assert.deepEqual(withComments(box, new Map()).map((i) => i.kind), ["tip", "follow"]);
});

test("one wallet can't fill an inbox: its own oldest items make room", () => {
  const led = (from: string, n: number): InboxItem => ({ kind: "led", key: `led:${coin}:${from}:${n}`, time: T0 + n, from, token: coin, eth: 0.01 });
  let box = addToInbox(emptyInbox(ME), [follow(C, T0 - 5_000)])!;
  for (let n = 0; n < MAX_INBOX + 20; n++) box = addToInbox(box, [led(B, n)])!;
  assert.equal(box.items.length, MAX_FROM_ONE + 1);
  assert.equal(box.items[0]!.from, C, "someone else's older item is still there");
  assert.equal(box.items[1]!.key, led(B, MAX_INBOX + 20 - MAX_FROM_ONE).key, "and the busy wallet keeps its newest");
  // All at once is no different from one by one.
  const many = Array.from({ length: MAX_INBOX + 20 }, (_, n) => led(B, n));
  assert.deepEqual(addToInbox(emptyInbox(ME), [follow(C, T0 - 5_000), ...many]), box);
});

test("a tip is one line at its block's time, however late or often it is announced", () => {
  const tip = (over: Partial<Parameters<typeof tipItem>[0]> = {}) =>
    tipItem({ tx: `0x${"AB".repeat(32)}`, logIndex: 3, blockTime: BigInt(T0 / 1000), from: B.toUpperCase().replace("0X", "0x"), token: COIN, wei: 10n ** 16n, text: "gm", ...over });
  assert.deepEqual(tip(), { kind: "tip", key: `tip:0x${"ab".repeat(32)}:3`, time: T0, from: B, token: coin, eth: 0.01, text: "gm" });
  const box = addToInbox(emptyInbox(ME), [tip()])!;
  assert.equal(addToInbox(box, [tip({ tx: `0x${"ab".repeat(32)}` })]), null, "the same transaction in another case is the same tip");
  assert.equal(addToInbox(box, [tip({ logIndex: 4 })])!.items.length, 2, "two tips in one transaction are two");
  // Announced after the last look but made before it: not new.
  assert.equal(unreadCount(box.items, T0 + 60_000), 0);
  // A full inbox of newer items has no room for it, so nothing is written.
  const full = addToInbox(emptyInbox(ME), Array.from({ length: MAX_INBOX }, (_, n) => follow(`0x${(n + 1000).toString(16).padStart(40, "0")}`, T0 + 1 + n)))!;
  assert.equal(addToInbox(full, [tip()]), null);
});

test("a turned-down request from before is never shown, and goes with the inbox's next change", () => {
  const house = (what: string, key: string) => ({ kind: "house", key, time: T0, from: B, tag: "TIGER", what }) as unknown as InboxItem;
  const old = { ...emptyInbox(ME), items: [house("asked", "a"), house("accepted", "b"), house("declined", "c")] };
  assert.deepEqual(old.items.filter(isShown).map((i) => i.key), ["a", "b"]);
  assert.deepEqual(addToInbox(old, [follow(C, T0 + 1)])!.items.map((i) => i.key).sort(), ["a", "b", follow(C, T0 + 1).key].sort());
  assert.deepEqual(dropFromInbox(old, ["a"])!.items.map((i) => i.key), ["b"]);
});
