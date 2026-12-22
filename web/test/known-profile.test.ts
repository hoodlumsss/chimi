// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { dojangCheck, keepKnown } from "../src/lib/chimi/known-profile-rules.ts";
import type { Profile } from "../src/lib/chimi/points-rules.ts";

const good: Profile = { name: "minjun.up.id", verified: true, at: 1 };

test("a Dojang that couldn't be read is not a missing Dojang", () => {
  assert.deepEqual(dojangCheck(good), { verified: true, unknown: false });
  assert.deepEqual(dojangCheck({ name: null, verified: false, at: 1 }), { verified: false, unknown: false });
  assert.deepEqual(dojangCheck({ name: null, verified: false, at: 1, unknown: true }), { verified: false, unknown: true });
  assert.deepEqual(dojangCheck(undefined), { verified: false, unknown: true }, "the whole read failed");
});

test("a read that failed never replaces a known answer", () => {
  const failed: Profile = { name: null, verified: false, at: 2, unknown: true, nameUnknown: true };
  assert.deepEqual(keepKnown(good, failed), good);
  // Only the name failed: the new answer about the Dojang counts, with the name as it was.
  assert.deepEqual(keepKnown(good, { name: null, verified: false, at: 2, nameUnknown: true }), { name: "minjun.up.id", verified: false, at: 2 });
  // Only the Dojang failed: the other way round.
  assert.deepEqual(keepKnown(good, { name: "new.up.id", verified: false, at: 2, unknown: true }), { name: "new.up.id", verified: true, at: 1 });
  // A real answer replaces it, a Dojang that is gone included.
  assert.deepEqual(keepKnown(good, { name: null, verified: false, at: 2 }), { name: null, verified: false, at: 2 });
});

test("a first read that failed isn't kept as an answer", () => {
  assert.equal(keepKnown(undefined, { name: "minjun.up.id", verified: false, at: 2, unknown: true }), undefined);
  // The name is still missing: shown without one, and marked so it is read again.
  const nameless = keepKnown(undefined, { name: null, verified: true, at: 2, nameUnknown: true })!;
  assert.deepEqual(nameless, { name: null, verified: true, at: 2, nameUnknown: true });
  assert.deepEqual(keepKnown(nameless, { name: null, verified: true, at: 3, nameUnknown: true }), { name: null, verified: true, at: 3, nameUnknown: true });
  assert.deepEqual(keepKnown(nameless, { ...good, at: 4 }), { ...good, at: 4 });
});
