// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY,
  afterFee,
  bpsText,
  depositProblem,
  faucetFor,
  growth,
  hasReady,
  isEmpty,
  parseUnits,
  refusal,
  sharesFor,
  sharesToRedeem,
  unitsInput,
  unitsText,
  valueOf,
  waitText,
  withdrawProblem,
  type Limits,
} from "../src/lib/chimi/earn-rules.ts";
import { GIWA_SEPOLIA } from "../src/lib/chimi/network-rules.ts";

const U = 10n ** 6n;
/** Junior's real price on 2026-12-27. */
const PRICE = 1_036_418_240_249_514_113n;
/** Mulle's minimum request since 2026-12-29 (10 before). The page reads it from the vault. */
const LIMITS: Limits = { min: 25n * U, max: 0n, seniorRoom: 1_000n * U, taking: true, paused: false };
const ask = { decimals: 6, symbol: "USDC", limits: LIMITS };

test("amounts are read in the asset's own decimals", () => {
  assert.equal(parseUnits("10", 6), 10n * U);
  assert.equal(parseUnits(".5", 6), 500_000n);
  assert.equal(parseUnits("0.000001", 6), 1n);
  assert.equal(parseUnits("0.0000001", 6), null);
  for (const bad of ["", "0", "abc", "-1", "1e3", "1,000", "."]) assert.equal(parseUnits(bad, 6), null, bad);
});

test("amounts are cut, never rounded up", () => {
  assert.equal(unitsText(1_234_567_890n, 6), "1,234.56");
  assert.equal(unitsText(9_999_999n, 6), "9.99");
  assert.equal(unitsText(1n, 6), "<0.01");
  assert.equal(unitsText(0n, 6), "0");
  assert.equal(unitsText(PRICE, 18, 4), "1.0364");
  assert.equal(unitsText(658_583_934_119n, 6, 0), "658,583");
});

test("what the buttons type reads back as the same amount", () => {
  for (const n of [1n, 10n * U, 1_234_567_890n, 1_000_001n]) assert.equal(parseUnits(unitsInput(n, 6), 6), n);
});

test("shares and their worth follow the price", () => {
  assert.equal(valueOf(100n * U, 10n ** 18n), 100n * U);
  assert.equal(sharesFor(100n * U, PRICE), 96_486_144n);
  assert.equal(sharesFor(100n * U, 0n), 0n);
});

test("a withdrawal's shares are worth at least what was typed, so Mulle's minimum can't miss by one unit", () => {
  const held = 500n * U;
  for (const typed of [25n * U, 25n * U + 1n, 33_333_333n, 499n * U]) {
    const shares = sharesToRedeem(typed, PRICE, held);
    assert.ok(valueOf(shares, PRICE) >= typed, String(typed));
    assert.ok(valueOf(shares - 1n, PRICE) < typed, String(typed));
  }
  // Everything, or more than there is, hands in exactly the holding.
  assert.equal(sharesToRedeem(valueOf(held, PRICE), PRICE, held), held);
  assert.equal(sharesToRedeem(10_000n * U, PRICE, held), held);
});

test("what stops a deposit", () => {
  const d = (text: string, more = {}) => depositProblem({ ...ask, text, balance: 5_000n * U, tranche: "senior", ...more });
  assert.equal(d(""), "Enter an amount");
  assert.equal(d("0"), "Enter an amount above 0");
  assert.equal(d("10"), "At least 25 USDC");
  assert.equal(d("24.99"), "At least 25 USDC");
  assert.equal(d("25"), null);
  assert.equal(d("6000"), "Not enough USDC");
  assert.equal(d("1001"), "Senior has room for 1,000 USDC");
  assert.equal(d("1001", { tranche: "junior" }), null);
  assert.equal(d("30", { limits: { ...LIMITS, seniorRoom: 5n * U } }), "Senior is full for now");
  assert.equal(d("200", { limits: { ...LIMITS, max: 100n * U } }), "At most 100 USDC");
  assert.equal(d("25", { limits: { ...LIMITS, taking: false } }), "Deposits are paused");
});

test("what stops a withdrawal", () => {
  const held = 50n * U;
  const w = (text: string, more = {}) => withdrawProblem({ ...ask, text, held, price: PRICE, ...more });
  assert.equal(w("", { held: 0n }), "Nothing to withdraw");
  assert.equal(w(""), "Enter an amount");
  assert.equal(w("25"), null);
  assert.equal(w("10"), "At least 25 USDC, or all of it");
  assert.equal(w("60"), "You have 51.82 USDC here");
  assert.equal(w(unitsInput(valueOf(held, PRICE), 6)), null);
  // Under the minimum is allowed when it empties the position.
  const crumbs = 3n * U;
  assert.equal(w(unitsInput(valueOf(crumbs, PRICE), 6), { held: crumbs }), null);
  assert.equal(w("25", { limits: { ...LIMITS, paused: true } }), "Withdrawals are paused");
  // A loss stops deposits, not the way out.
  assert.equal(w("25", { limits: { ...LIMITS, taking: false } }), null);
});

test("fees and growth", () => {
  assert.equal(afterFee(10_000n * U, 2), 9_998n * U);
  assert.equal(afterFee(100n, 0), 100n);
  assert.equal(bpsText(2), "0.02%");
  assert.equal(bpsText(15), "0.15%");
  assert.equal(growth(PRICE, 1_025_359_420_316_385_765n)!.toFixed(2), "1.08");
  assert.equal(growth(undefined, PRICE), undefined);
});

test("a place in the vault: empty, waiting or ready", () => {
  assert.ok(isEmpty(EMPTY));
  assert.ok(!isEmpty({ ...EMPTY, withdrawing: 1n }));
  assert.ok(!hasReady({ ...EMPTY, depositing: 1n, withdrawing: 1n }));
  assert.ok(hasReady({ ...EMPTY, filled: 1n }));
  assert.ok(hasReady({ ...EMPTY, cashed: 1n }));
});

test("the faucet gives once a day, never more than it holds, and never nothing", () => {
  const f = { max: 50n * U, stock: 5_000_000n * U, last: 0n, cooldown: 86_400n, now: 1_798_431_800 };
  assert.deepEqual(faucetFor(f), { amount: 50n * U, wait: 0 });
  assert.deepEqual(faucetFor({ ...f, last: 1_798_431_741n }), { amount: 50n * U, wait: 86_341 });
  assert.deepEqual(faucetFor({ ...f, last: 1_798_345_400n }), { amount: 50n * U, wait: 0 });
  assert.deepEqual(faucetFor({ ...f, stock: 40n * U }), { amount: 40n * U, wait: 0 });
  assert.equal(faucetFor({ ...f, stock: 0n }), undefined);
  assert.equal(faucetFor({ ...f, max: 0n }), undefined);
  assert.equal(waitText(86_341), "24h");
  assert.equal(waitText(3_601), "2h");
  assert.equal(waitText(3_600), "60 min");
  assert.equal(waitText(20), "1 min");
});

test("Mulle's refusals are said in plain words, and unknown ones are left alone", () => {
  const say = (name?: string) => refusal(name, { dojang: "GIWA testnet" });
  assert.match(say("NotAllowed")!, /GIWA testnet Dojang/);
  assert.match(say("SeniorCapReached")!, /Senior is full/);
  assert.match(say("CooldownActive")!, /24 hours/);
  assert.equal(say("Whatever"), undefined);
  assert.equal(say(undefined), undefined);
});

test("the vault on GIWA Sepolia: Senior then Junior, in the order of Mulle's own tranche numbers", () => {
  const e = GIWA_SEPOLIA.earn!;
  assert.deepEqual(e.tranches.map((t) => t.key), ["senior", "junior"]);
  for (const a of [e.manager, e.gate, e.asset.address, e.asset.faucet!, ...e.tranches.flatMap((t) => (t.token ? [t.vault, t.token] : [t.vault]))]) assert.match(a, /^0x[0-9a-fA-F]{40}$/);
  // Both parts open together or not at all, so nobody is offered half a vault.
  assert.ok(e.tranches.every((t) => !!t.token) || e.tranches.every((t) => !t.token));
  // Senior's money must not land in Junior: no address is listed twice.
  const all = e.tranches.flatMap((t) => (t.token ? [t.vault, t.token] : [t.vault])).map((a) => a.toLowerCase());
  assert.equal(new Set(all).size, all.length);
});
