// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { recentActions, signedOnce, type LastAction } from "../src/lib/chimi/last-action-rules.ts";

const TTL = 5 * 60_000;
const T0 = Date.parse("2026-12-01T00:00:00Z");
const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";

type Doc = { lastAction: LastAction; count: number };
const empty = (): Doc => ({ lastAction: {}, count: 0 });
const bump = (d: Doc): Doc => ({ ...d, count: d.count + 1 });
const send = (doc: Doc, wallet: string, time: number, now: number, change = bump) => signedOnce(doc, { wallet, time }, now, TTL, change);

/** The same numbers every run. */
function dice(seed: number) {
  let x = seed;
  return () => {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
    return x / 2_147_483_648;
  };
}

test("a signature works once, and only a newer one after it", () => {
  const one = send(empty(), A, T0, T0);
  assert.ok(!("error" in one));
  assert.deepEqual(one, { count: 1, lastAction: { [A]: T0 } });
  for (const time of [T0, T0 - 1]) assert.deepEqual(send(one, A, time, T0 + 1), { error: "That signature was already used.", status: 409 });
  assert.ok(!("error" in send(one, B, T0, T0 + 1)), "each wallet has its own");
  assert.ok(!("error" in send(one, A, T0 + 1, T0 + 1)));
});

test("a signature is good for five minutes either side of its time", () => {
  assert.ok(!("error" in send(empty(), A, T0, T0 + TTL)));
  assert.ok(!("error" in send(empty(), A, T0, T0 - TTL)));
  for (const now of [T0 + TTL + 1, T0 - TTL - 1]) assert.deepEqual(send(empty(), A, T0, now), { error: "That signature has expired. Try again.", status: 401 });
});

test("a refused change, or one that changes nothing, leaves the document as it was", () => {
  const doc = empty();
  assert.equal(send(doc, A, T0, T0, (d) => d), doc);
  const no = { error: "No.", status: 400 };
  assert.equal(signedOnce(doc, { wallet: A, time: T0 }, T0, TTL, () => no), no);
  assert.deepEqual(doc, empty());
});

test("entries too old to matter go with every write", () => {
  const last = { [A]: T0 - 2 * TTL - 1, [B]: T0 - 2 * TTL };
  assert.deepEqual(recentActions(last, T0, TTL), { [B]: T0 - 2 * TTL });
  const out = send({ count: 0, lastAction: last }, "0xc3", T0, T0);
  assert.ok(!("error" in out));
  assert.deepEqual(out.lastAction, { [B]: T0 - 2 * TTL, "0xc3": T0 });
});

test("no signature that would still be accepted can be used twice, whatever has been dropped since", () => {
  const roll = dice(7);
  const wallets = Array.from({ length: 6 }, (_, i) => `0x${i}`);
  let doc = empty();
  const used: { wallet: string; time: number }[] = [];
  let clock = T0;
  let dropped = 0;
  let replays = 0;
  for (let i = 0; i < 20_000; i++) {
    clock += Math.floor(roll() * roll() * 3 * TTL);
    // Two servers whose clocks are up to a signature's life apart.
    const now = clock + (roll() < 0.5 ? 0 : -TTL);
    const wallet = wallets[Math.floor(roll() * wallets.length)]!;
    const before = Object.keys(doc.lastAction).length;
    // Signed anywhere in the window, on either edge as well.
    const time = now + Math.round((roll() * 2 - 1) * TTL * 1.01);
    const out = send(doc, wallet, time, now);
    if (!("error" in out)) {
      doc = out;
      used.push({ wallet, time });
      if (Object.keys(doc.lastAction).length < before) dropped++;
    }
    // Everything used so far that could possibly still pass, sent again to either server at any later moment.
    const later = clock + Math.floor(roll() * TTL);
    for (const s of used.slice(-40)) {
      for (const at of [clock, clock - TTL, later, later - TTL]) {
        replays++;
        assert.ok("error" in send(doc, s.wallet, s.time, at), `${s.wallet} ${s.time} was accepted twice`);
      }
    }
  }
  assert.ok(used.length > 3_000 && dropped > 100 && replays > 1_000_000, `${used.length} used, ${dropped} dropped, ${replays} sent again`);
});

test("a signature that changed nothing isn't written down, so it can count until it expires or a newer change is made", () => {
  const still = send(empty(), A, T0, T0, (d) => d);
  assert.ok(!("error" in still));
  assert.deepEqual(still.lastAction, {});
  const used = send(still, A, T0, T0 + 1);
  assert.ok(!("error" in used) && used.count === 1, "it changes something once");
  assert.ok("error" in send(used, A, T0, T0 + 2), "and only once");
  const newer = send(still, A, T0 + 5, T0 + 5);
  assert.ok(!("error" in newer) && "error" in send(newer, A, T0, T0 + 6), "a newer change shuts it out");
});
