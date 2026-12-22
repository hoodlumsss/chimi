import type { PoolSwap } from "@/lib/chimi/market";

/*
 * Copying a buy from a link (/coin/<coin>?copy=<wallet>&eth=<size>). Anyone can write such a link, so nothing in it is
 * repeated as fact: the page says whose buy it is, and how much, only from that wallet's own trade on the chain.
 */

/** The sizes on offer. Only one of these is remembered as this browser's usual size. */
export const COPY_SIZES = ["0.01", "0.05", "0.1"];

/** The size this browser last picked, from what it saved. Anything but one of the usual sizes is dropped. */
export const usualSize = (saved: string | null | undefined): string => (saved && COPY_SIZES.includes(saved) ? saved : COPY_SIZES[0]!);

/** An `eth` from a link: a plain, possible amount of ETH, or nothing. */
export function linkEth(value: unknown): number | undefined {
  const eth = Number(value);
  return Number.isFinite(eth) && eth > 0 && eth <= 1_000_000 ? eth : undefined;
}

type Trade = Pick<PoolSwap, "recipient" | "buy" | "received" | "ethAmount">;

/**
 * The buy a copy link is about, among the coin's trades (oldest first): one the wallet made itself, not coins someone else
 * bought for it. The newest, unless the link's size matches an earlier one. Undefined when the wallet has none here.
 */
export function buyToCopy<T extends Trade>(trades: readonly T[] | undefined, wallet: string | undefined, eth?: number): T | undefined {
  if (!trades || !wallet) return undefined;
  const who = wallet.toLowerCase();
  const theirs = trades.filter((t) => t.buy && !t.received && t.ethAmount > 0n && t.recipient.toLowerCase() === who);
  const near = eth === undefined ? [] : theirs.filter((t) => Math.abs(Number(t.ethAmount) / 1e18 - eth) <= eth * 0.001);
  return near.at(-1) ?? theirs.at(-1);
}

/** Their size to four figures, as it would be typed, for the "Same" button. Nothing for dust or a size nobody would mean to copy. */
export function sameSize(ethAmount: bigint): string | undefined {
  const eth = Number(ethAmount) / 1e18;
  if (!(eth >= 0.0001 && eth <= 1_000)) return undefined;
  return String(Number(eth.toPrecision(4)));
}
