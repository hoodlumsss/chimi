import { useEffect, useState } from "react";
import type { Address } from "viem";
import { antiSnipeAbi, hookAbi, type Deployment } from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import { hookSnipeAt } from "@/lib/chimi/hook-rules";
import { antiSnipeAt } from "@/lib/chimi/launch-rules";

/*
 * A coin's anti-snipe, read from the coin (contracts/src/ChimiCoinV2.sol). The time it lasts and when it started never
 * change, so they are read once per coin and kept for the visit; coins from before anti-snipe don't have the
 * functions, and that answer is kept too. The fall is then counted on the chain's clock, not this device's.
 *
 * A hook coin's anti-snipe lives in the hook, not the coin (../hooks/src/ChimiHook.sol), and it works differently: a
 * buy during the fall pays an extra fee in ETH, which goes to the coin's holders, and gets coins for the rest. The
 * router's quote has that fee in it, so the minimum received does protect the buyer. `hook` marks which kind it is.
 */

/** Where to read a hook coin's anti-snipe: the hook and the coin's pool id. */
export type HookGuard = { hook: Address; poolId: `0x${string}` };

/** `HookGuard` for a coin, or undefined for a coin that isn't a hook coin. */
export const hookGuard = (d: Deployment | null | undefined, coin: { poolId?: `0x${string}` } | null | undefined): HookGuard | undefined =>
  d?.hooks && coin?.poolId ? { hook: d.hooks.hook, poolId: coin.poolId } : undefined;

export type AntiSnipe = {
  /** How long the fall lasts, in seconds. */
  seconds: number;
  /** When it started (the chain's time), 0 if the launch isn't finished. */
  start: number;
  /** The chain's clock minus this device's, in seconds. */
  ahead: number;
  /** True for a hook coin: the cut is a fee in ETH paid to the coin's holders, and quotes include it. */
  hook?: boolean;
};

const known = new Map<string, Promise<AntiSnipe | null>>();

async function read(token: Address, from?: HookGuard): Promise<AntiSnipe | null> {
  if (from) {
    const [[start, duration], block] = await Promise.all([
      publicClient.readContract({ address: from.hook, abi: hookAbi, functionName: "antiSnipe", args: [from.poolId] }),
      publicClient.getBlock({ blockTag: "latest" }),
    ]);
    if (!(duration > 0)) return null;
    return { seconds: duration, start, ahead: Number(block.timestamp) - Math.floor(Date.now() / 1000), hook: true };
  }
  let seconds: number;
  try {
    seconds = Number(await publicClient.readContract({ address: token, abi: antiSnipeAbi, functionName: "ANTI_SNIPE_SECONDS" }));
  } catch {
    // No such function: a coin from before anti-snipe.
    return null;
  }
  if (!(seconds > 0)) return null;
  const [start, block] = await Promise.all([
    publicClient.readContract({ address: token, abi: antiSnipeAbi, functionName: "antiSnipeStart" }),
    publicClient.getBlock({ blockTag: "latest" }),
  ]);
  return { seconds, start: Number(start), ahead: Number(block.timestamp) - Math.floor(Date.now() / 1000) };
}

/** A coin's anti-snipe, or null for a coin without one. Asked once per coin; a failed read is asked again. */
export function readAntiSnipe(token: Address, from?: HookGuard): Promise<AntiSnipe | null> {
  const key = token.toLowerCase();
  let got = known.get(key);
  if (!got) {
    got = read(token, from);
    known.set(key, got);
    got.catch(() => known.delete(key));
  }
  return got;
}

/** Where a coin's fall stands right now, by the chain's clock. */
export const antiSnipeNow = (a: AntiSnipe) => (a.hook ? hookSnipeAt : antiSnipeAt)(a.start, a.seconds, Date.now() / 1000 + a.ahead);

/** Everything burned from early buys so far, in the coin's smallest unit. */
export const readAntiSnipeBurned = (token: Address) => publicClient.readContract({ address: token, abi: antiSnipeAbi, functionName: "antiSnipeBurned" });

/** For a hook coin: the early-buy fees still held for its holders, in wei (they are paid out once the fall is over). */
export const readHookSnipeHeld = (from: HookGuard) => publicClient.readContract({ address: from.hook, abi: hookAbi, functionName: "snipeFees", args: [from.poolId] });

/**
 * A coin's anti-snipe for a page: what it was launched with, and where the fall stands, counted every second while
 * it runs. Null while unread and for a coin without one.
 */
export function useAntiSnipe(token: Address | undefined, skip = false, from?: HookGuard) {
  const [state, setState] = useState<AntiSnipe | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    setState(null);
    if (!token || skip) return;
    let off = false;
    void readAntiSnipe(token, from)
      .then((a) => {
        if (!off) setState(a);
      })
      .catch(() => undefined);
    return () => {
      off = true;
    };
  }, [token, skip, from?.hook, from?.poolId]); // eslint-disable-line react-hooks/exhaustive-deps
  const running = !!state && antiSnipeNow(state).on;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [running]);
  if (!state) return null;
  return { ...state, ...antiSnipeNow(state) };
}
