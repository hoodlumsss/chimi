/*
 * The Earn page's rules, apart from the page: reading amounts, what shares are worth, what stops a deposit or a
 * withdrawal, and what to say when Mulle's contracts refuse one. Pure, so they're tested on their own
 * (web/test/earn.test.ts).
 *
 * Mulle's vaults don't fill a deposit at once. A deposit is a request; the next settlement (about once an hour on GIWA
 * Sepolia) prices it, and then the shares are claimed. A withdrawal goes the same way, usually at the second settlement.
 * Requests can't be cancelled.
 */

/** Prices are per share with 18 decimals, whatever the asset's own. */
const ONE = 10n ** 18n;
const BPS = 10_000n;

/** An amount as typed ("10", ".5"), in the asset's smallest unit. Null when it isn't one, or isn't more than zero. */
export function parseUnits(text: string, decimals: number): bigint | null {
  const t = text.trim();
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const [whole = "", frac = ""] = t.split(".");
  if (frac.length > decimals) return null;
  const units = BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
  return units > 0n ? units : null;
}

/** An amount for reading: 1,234.5 · 0.05 · 0. Cut, never rounded up, so it can't show more than there is. */
export function unitsText(units: bigint, decimals: number, places = 2): string {
  const scale = 10n ** BigInt(decimals);
  const whole = units / scale;
  const frac = (units % scale).toString().padStart(decimals, "0").slice(0, places).replace(/0+$/, "");
  if (units > 0n && whole === 0n && !frac) return `<0.${"0".repeat(places - 1)}1`;
  return `${whole.toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
}

/** An amount for the input box: every decimal kept and no commas, so it reads back as the same amount. */
export function unitsInput(units: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const frac = (units % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${units / scale}${frac ? `.${frac}` : ""}`;
}

/** What `shares` are worth at `price`. */
export const valueOf = (shares: bigint, price: bigint) => (shares * price) / ONE;

/** The shares a deposit buys at `price`, about: the real price is set at the settlement. */
export const sharesFor = (assets: bigint, price: bigint) => (price > 0n ? (assets * ONE) / price : 0n);

/**
 * The shares to hand in for `assets` out. Rounded up, since Mulle checks their value against the minimum and one unit
 * short is refused; all of them when that is the whole holding or more.
 */
export function sharesToRedeem(assets: bigint, price: bigint, held: bigint): bigint {
  if (price <= 0n || assets >= valueOf(held, price)) return held;
  const shares = (assets * ONE + price - 1n) / price;
  return shares > held ? held : shares;
}

export const afterFee = (assets: bigint, feeBps: number) => assets - (assets * BigInt(feeBps)) / BPS;

/** "0.02%" from 2 basis points. */
export const bpsText = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;

/** How far a share price moved, in percent. Undefined when either price is missing. */
export function growth(now: bigint | undefined, then: bigint | undefined): number | undefined {
  if (!now || !then) return undefined;
  return (Number(now - then) / Number(then)) * 100;
}

export type Tranche = "senior" | "junior";

/** What the vault allows at the moment. */
export type Limits = {
  min: bigint;
  /** 0: no limit. */
  max: bigint;
  /** How much more Senior can take before Junior is too thin to stand in front of it. */
  seniorRoom: bigint;
  /** Deposits are on: set up, not paused, and not stopped after a loss. */
  taking: boolean;
  paused: boolean;
};

type Ask = { text: string; decimals: number; symbol: string; limits?: Limits };

/** Why the Deposit button can't send yet, as its label; null when it can. */
export function depositProblem({ text, decimals, symbol, limits, balance, tranche }: Ask & { balance?: bigint; tranche: Tranche }): string | null {
  if (limits && !limits.taking) return "Deposits are paused";
  if (!text.trim()) return "Enter an amount";
  const amount = parseUnits(text, decimals);
  if (amount === null) return "Enter an amount above 0";
  if (balance !== undefined && amount > balance) return `Not enough ${symbol}`;
  if (limits && amount < limits.min) return `At least ${unitsText(limits.min, decimals)} ${symbol}`;
  if (limits && limits.max > 0n && amount > limits.max) return `At most ${unitsText(limits.max, decimals)} ${symbol}`;
  if (limits && tranche === "senior" && amount > limits.seniorRoom) return limits.seniorRoom < limits.min ? "Senior is full for now" : `Senior has room for ${unitsText(limits.seniorRoom, decimals)} ${symbol}`;
  return null;
}

/** Why the Withdraw button can't send yet, as its label; null when it can. `held` is in shares. */
export function withdrawProblem({ text, decimals, symbol, limits, held, price }: Ask & { held?: bigint; price?: bigint }): string | null {
  if (limits?.paused) return "Withdrawals are paused";
  if (held === 0n) return "Nothing to withdraw";
  if (!text.trim()) return "Enter an amount";
  const amount = parseUnits(text, decimals);
  if (amount === null) return "Enter an amount above 0";
  if (held === undefined || price === undefined) return null;
  const worth = valueOf(held, price);
  if (amount > worth) return `You have ${unitsText(worth, decimals)} ${symbol} here`;
  const shares = sharesToRedeem(amount, price, held);
  // Mulle's own rule: under the minimum is fine only when it empties the position.
  if (limits && shares < held && valueOf(shares, price) < limits.min) return `At least ${unitsText(limits.min, decimals)} ${symbol}, or all of it`;
  if (limits && limits.max > 0n && valueOf(shares, price) > limits.max) return `At most ${unitsText(limits.max, decimals)} ${symbol} at a time`;
  return null;
}

/** One wallet's place in one tranche. Assets are in the asset's units, shares in the share's. */
export type Position = {
  shares: bigint;
  /** Asked to deposit, waiting for a settlement. */
  depositing: bigint;
  /** Settled: the deposit that was filled, and the shares to claim for it. */
  filled: bigint;
  sharesReady: bigint;
  /** Shares handed in, waiting for a settlement. */
  withdrawing: bigint;
  /** Settled: the shares cashed in, and what they paid before the withdrawal fee. */
  cashed: bigint;
  assetsReady: bigint;
};

export const EMPTY: Position = { shares: 0n, depositing: 0n, filled: 0n, sharesReady: 0n, withdrawing: 0n, cashed: 0n, assetsReady: 0n };

export const isEmpty = (p: Position) => Object.values(p).every((v) => v === 0n);

/** Whether something is settled and waiting for the wallet to claim it. */
export const hasReady = (p: Position) => p.filled > 0n || p.cashed > 0n;

/** What the test-money faucet has for a wallet: how much in one go, and how many seconds until it gives again (0 = now). */
export type FaucetNow = { amount: bigint; wait: number };

/**
 * Mulle's faucet gives a wallet up to `max` once every `cooldown` seconds, while it has `stock`. A wallet that never
 * claimed has `last` 0. Undefined when there is nothing to give: a claim of 0 goes through and still starts the wait.
 */
export function faucetFor({ max, stock, last, cooldown, now }: { max: bigint; stock: bigint; last: bigint; cooldown: bigint; now: number }): FaucetNow | undefined {
  const amount = stock < max ? stock : max;
  if (amount <= 0n) return undefined;
  return { amount, wait: last === 0n ? 0 : Math.max(0, Number(last + cooldown) - now) };
}

/** A wait as people say it, rounded up so it never promises too early: "23h", "1 min". */
export const waitText = (seconds: number) => (seconds > 3600 ? `${Math.ceil(seconds / 3600)}h` : `${Math.max(1, Math.ceil(seconds / 60))} min`);

/** What to tell someone when Mulle's contracts refuse, by the name of their error. Undefined for one we don't know. */
export function refusal(name: string | undefined, { dojang }: { dojang: string }): string | undefined {
  switch (name) {
    case "NotAllowed":
      return `This vault needs a ${dojang} Dojang, and this wallet doesn’t have one.`;
    case "BelowMinRequest":
      return "That’s under the vault’s minimum.";
    case "AboveMaxRequest":
      return "That’s over the vault’s limit for one request.";
    case "SeniorCapReached":
      return "Senior is full for now. Try a smaller amount, or Junior.";
    case "DepositsHalted":
      return "Mulle has stopped deposits after a loss in Junior.";
    case "NotSeeded":
    case "GateNotSet":
    case "NotVault":
    case "BadProductStatus":
      return "This vault isn’t taking requests yet.";
    case "Paused":
      return "Mulle has paused this vault.";
    case "NoFeeTank":
      return "The vault can’t take new requests right now. Try again later.";
    case "CooldownActive":
      return "This wallet has had its test money for today. The faucet gives again 24 hours after the last time.";
    case "TokenNotSupported":
      return "The faucet has stopped giving this token.";
    case "NotSettled":
      return "Not settled yet. It’s ready after the next settlement.";
    case "NothingClaimable":
    case "ClaimMismatch":
      return "Nothing to claim any more. It may have been claimed already.";
    default:
      return undefined;
  }
}
