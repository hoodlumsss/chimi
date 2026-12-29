/*
 * The two launch options a creator sets on ChimiPadV5, as plain numbers (no app imports, so tests can run it directly):
 * the holders' share of the ETH fees, and anti-snipe.
 *
 * Anti-snipe (contracts/src/ChimiCoinV2.sol): for the time the creator picked, coins leaving the pool to a buyer are
 * cut, and the cut is burned. The cut starts at 99% the moment the launch (and the creator's own first buy) is done
 * and falls in a straight line to nothing. Sells and wallet-to-wallet transfers are never cut.
 */

import { clampHolderBps, maxHolderBps } from "./fee-rules.ts";

/** The cut on a buy in the launch's own block, in basis points. */
export const ANTI_SNIPE_START_BPS = 9_900;
/** The longest fall the coin accepts, in seconds. */
export const ANTI_SNIPE_MAX = 30 * 60;
/** The times the launch form offers, in seconds. 0 is off. */
export const ANTI_SNIPE_STOPS = [0, 10, 30, 60, 300, 900, 1_800] as const;

/** The cut on a buy `elapsed` seconds into a fall of `duration` seconds, in basis points: the coin's own sum. */
export function antiSnipeCutBps(elapsed: number, duration: number): number {
  if (!(duration > 0) || !(elapsed >= 0) || elapsed >= duration) return 0;
  return Math.floor((ANTI_SNIPE_START_BPS * (duration - Math.floor(elapsed))) / duration);
}

/** What a buy keeps, in basis points of what the pool sent. */
export const antiSnipeKeptBps = (elapsed: number, duration: number) => 10_000 - antiSnipeCutBps(elapsed, duration);

/** Where a coin's fall stands at `now` (seconds). `start` 0 means it never had one. */
export function antiSnipeAt(start: number, duration: number, now: number): { on: boolean; cutBps: number; keptBps: number; left: number } {
  if (!(start > 0) || !(duration > 0)) return { on: false, cutBps: 0, keptBps: 10_000, left: 0 };
  const elapsed = Math.max(0, Math.floor(now) - start);
  const cutBps = antiSnipeCutBps(elapsed, duration);
  return { on: elapsed < duration, cutBps, keptBps: 10_000 - cutBps, left: Math.max(0, duration - elapsed) };
}

/** What is left of `amount` after a cut. */
export const afterCut = (amount: bigint, cutBps: number) => amount - (amount * BigInt(cutBps)) / 10_000n;

/** "10 s", "1 min", "30 min"; "Off" for none. */
export function fallLabel(seconds: number, short = false): string {
  if (!(seconds > 0)) return "Off";
  if (seconds < 60) return short ? `${seconds}s` : `${seconds} sec`;
  const minutes = seconds / 60;
  const text = Number.isInteger(minutes) ? String(minutes) : minutes.toFixed(1);
  return short ? `${text}m` : `${text} min`;
}

/** "0:42", "12:05". */
export function clockText(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "1%", "25.5%", "100%" from basis points; below 10% it keeps a decimal, so 1% never reads as 0%. */
export function keptLabel(bps: number): string {
  const pct = bps / 100;
  return `${pct >= 10 || Number.isInteger(pct) ? Math.floor(pct) : Number(pct.toFixed(1))}%`;
}

/** The burned part beside `keptLabel`, so the two always read as adding up to 100%: "93.7%" beside "6.3%". */
export function cutLabel(keptBps: number): string {
  return `${Number((100 - Number.parseFloat(keptLabel(keptBps))).toFixed(1))}%`;
}

/** Five moments of a fall, from the launch to its end, for the preview: what a buy keeps at each. */
export function fallMoments(duration: number): { at: number; keptBps: number }[] {
  if (!(duration > 0)) return [];
  return [0, 0.25, 0.5, 0.75, 1].map((part) => {
    const at = Math.round(duration * part);
    return { at, keptBps: antiSnipeKeptBps(at, duration) };
  });
}

export type Stance = { id: "mine" | "classic" | "even" | "theirs"; label: string; holderBps: number };

/** The holders' share, as four ready stances. "Even" halves the creator's side; "theirs" gives all of it away. */
export function stances(burnOwnCoin: boolean): Stance[] {
  const max = maxHolderBps(burnOwnCoin);
  return [
    { id: "mine", label: "Keep it all", holderBps: 0 },
    { id: "classic", label: "Classic", holderBps: 1_000 },
    { id: "even", label: "Half each", holderBps: max / 2 },
    { id: "theirs", label: "Give it all", holderBps: max },
  ];
}

/** The holders' share for a pointer at `x` of a bar `width` wide (the bar is the whole fee; holders start at its left). */
export function holderBpsAt(x: number, width: number, burnOwnCoin: boolean): number {
  if (!(width > 0)) return 0;
  return clampHolderBps(Math.round((x / width) * 100) * 100, burnOwnCoin);
}

/** The holders' share after a key on the bar's handle, or null for a key it doesn't take. */
export function holderBpsAfterKey(key: string, bps: number, burnOwnCoin: boolean): number | null {
  const step = { ArrowRight: 100, ArrowUp: 100, ArrowLeft: -100, ArrowDown: -100, PageUp: 1_000, PageDown: -1_000 }[key];
  if (step !== undefined) return clampHolderBps(bps + step, burnOwnCoin);
  if (key === "Home") return 0;
  if (key === "End") return maxHolderBps(burnOwnCoin);
  return null;
}

/** ETH (as a number) that `bps` of the fees is, on `buysEth` of buys through a pool with `fee` (hundredths of a bip). */
export const feeShareEth = (buysEth: number, fee: number, bps: number) => (buysEth * fee * bps) / 1_000_000 / 10_000;
