/*
 * The sums for hook launches (../hooks): coins launched on Uniswap v4 through Chimi's hook. No chain reads here, so
 * they can be tested on their own.
 */

/** A coin's whole supply, in its smallest unit. */
const SUPPLY = 1_000_000_000n * 10n ** 18n;
/** The coins the first pad prices its opening against (InstantErc20QuoteFactory.VIRTUAL_TOKEN_INIT). */
const PAD_VIRTUAL_COINS = 1_066_666_666_666_666_666_666_666_666n;
/** The first pad's opening setting when hook launches were built: about a 1.1 ETH market cap. */
const PAD_VIRTUAL_QUOTE = 1_180_308_761_395_051_186n;
/** The launcher's own limits on an opening market cap. */
export const MIN_START_MCAP = 10n ** 18n;
export const MAX_START_MCAP = 100_000n * 10n ** 18n;

/**
 * The opening market cap, in wei, that matches the first pad's opening price: its ETH setting is the price of
 * `PAD_VIRTUAL_COINS` coins, so the whole supply is worth that much scaled down. Kept inside the launcher's limits.
 */
export function startMcapFrom(padVirtualQuote: bigint | undefined): bigint {
  const quote = padVirtualQuote && padVirtualQuote > 0n ? padVirtualQuote : PAD_VIRTUAL_QUOTE;
  const mcap = (quote * SUPPLY) / PAD_VIRTUAL_COINS;
  return mcap < MIN_START_MCAP ? MIN_START_MCAP : mcap > MAX_START_MCAP ? MAX_START_MCAP : mcap;
}

/** Whether a failed trade was refused by a hook coin's opening wallet limit: its selector, anywhere in the error. */
export function hitWalletLimit(err: unknown, selector: string, depth = 0): boolean {
  if (err == null || depth > 8) return false;
  if (typeof err === "string") return err.toLowerCase().includes(selector);
  if (typeof err !== "object") return false;
  if (err instanceof Error && err.message.toLowerCase().includes(selector)) return true;
  return Object.values(err).some((value) => hitWalletLimit(value, selector, depth + 1));
}

/** What to tell someone whose buy the opening limit refused. */
export const WALLET_LIMIT_NOTE = "This coin just launched, and for its first moments no wallet can hold more than a small share of it. Buy less, or try again in a minute.";

/** The hook's own fee on every trade, in basis points of the ETH side. */
export const HOOK_FEE_BPS = 100;
/** What a buy pays the hook in the launch's own second, in basis points: the anti-snipe extra and the hook's fee together. */
export const HOOK_SNIPE_START_BPS = 9_900;

/**
 * The anti-snipe extra a buy pays `elapsed` seconds into a fall of `duration` seconds, in basis points of the ETH it
 * spends: the hook's own sum (ChimiHook._snipeBps). It starts at 98% (with the hook's 1%, 99% in all) and falls in a
 * straight line to nothing.
 */
export function hookSnipeBps(elapsed: number, duration: number): number {
  if (!(duration > 0) || !(elapsed >= 0) || elapsed >= duration) return 0;
  return Math.floor(((HOOK_SNIPE_START_BPS - HOOK_FEE_BPS) * (duration - Math.floor(elapsed))) / duration);
}

/** Where a hook coin's fall stands at `now` (seconds). `start` 0 means it never had one. Same shape as `antiSnipeAt`. */
export function hookSnipeAt(start: number, duration: number, now: number): { on: boolean; cutBps: number; keptBps: number; left: number } {
  if (!(start > 0) || !(duration > 0)) return { on: false, cutBps: 0, keptBps: 10_000, left: 0 };
  const elapsed = Math.max(0, Math.floor(now) - start);
  const cutBps = hookSnipeBps(elapsed, duration);
  return { on: elapsed < duration, cutBps, keptBps: 10_000 - cutBps, left: Math.max(0, duration - elapsed) };
}

/** Five moments of a hook coin's fall, for the launch form's preview: what is left of a buy after the early fee at each. */
export function hookFallMoments(duration: number): { at: number; keptBps: number }[] {
  if (!(duration > 0)) return [];
  return [0, 0.25, 0.5, 0.75, 1].map((part) => {
    const at = Math.round(duration * part);
    return { at, keptBps: 10_000 - hookSnipeBps(at, duration) };
  });
}
