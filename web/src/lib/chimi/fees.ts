import { zeroAddress, type Address } from "viem";
import { dexOf, hookAbi, hookLockerAbi, hookPoolKey, lockerAbi, type Deployment } from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import { isHookCoin, type Coin } from "@/lib/chimi/market";

/*
 * Every coin's launch liquidity sits in its DEX's locker and earns the pool's fee (1% on the first DEX, 2% on the
 * second). The ETH side of what it earns is split between the coin's creator, the platform and, on the second DEX,
 * the CHIMI flywheel; the coin side is burned. Nothing is paid out until someone sweeps the position, which anyone may
 * do (the flywheel's keeper does it daily): the money goes to the wallets on the lock. A creator's share arrives as ETH
 * when their wallet is a plain one and the deployment has `ethPayouts`, and as wrapped ETH otherwise (claim-rules.ts).
 *
 * A hook coin (../hooks) earns two fees, the hook's and the pool's, and the hook keeps the books for both. Its
 * creator's share is claimed from the hook in one call, which sweeps the pool's fee in first; anyone may make it, and
 * the money only ever goes to the creator. It is paid the same way: ETH to a plain wallet, wrapped ETH to a contract.
 */

/** One launch position to sweep: the locker holding it and its id there. Ids repeat across DEXes, lockers don't. */
export type LockedPosition = {
  locker: Address;
  positionId: bigint;
  /** Set for a hook coin: there is no position id, the claim is made at the hook for this coin's pool. */
  hook?: { token: Address; tokenIs0: boolean };
};

export type CreatorFees = {
  positionId: bigint;
  /** The locker holding the position (the coin's DEX's). */
  locker: Address;
  /** Where the creator's share is paid: the wallet put on the lock when the coin launched. */
  wallet: Address;
  /** The creator's share of the ETH side, in hundredths of a percent. */
  shareBps: number;
  /** The creator's share of the ETH-side fees not yet swept, in wei. */
  creator: bigint;
  /** All ETH-side fees not yet swept, in wei: the creator's share and the platform's. */
  eth: bigint;
  /** Coin-side fees not yet swept. A sweep burns them. */
  coins: bigint;
  /** Set for a hook coin (see `LockedPosition.hook`); `locker` is then the hook. */
  hook?: { token: Address; tokenIs0: boolean };
};

/** What a sweep of this coin's launch position would pay out right now. */
export async function loadCreatorFees(dep: Deployment, coin: Coin): Promise<CreatorFees | null> {
  if (coin.preview) return null;
  if (isHookCoin(coin)) return dep.hooks ? loadHookCreatorFees(dep, coin) : null;
  if (coin.positionId === undefined) return null;
  const locker = dexOf(dep, coin).locker;
  const [sweep, split] = await Promise.all([
    // A dry run of the sweep answers with what it would collect. Naming a sender keeps it out of the
    // shared multicall, where a second dry run of the same position would find the fees already taken.
    publicClient.simulateContract({
      address: locker,
      abi: lockerAbi,
      functionName: "collectFees",
      args: [coin.positionId],
      account: zeroAddress,
    }),
    publicClient.readContract({ address: locker, abi: lockerAbi, functionName: "creatorSplits", args: [coin.positionId] }),
  ]);
  const [amount0, amount1] = sweep.result;
  const eth = coin.tokenIs0 ? amount1 : amount0;
  const coins = coin.tokenIs0 ? amount0 : amount1;
  const [wallet, shareBps] = split;
  return { positionId: coin.positionId, locker, wallet, shareBps, creator: creatorShare(eth, shareBps), eth, coins };
}

/** The same for a hook coin: dry runs of the pool's sweep and of the claim, which say what each would move. */
async function loadHookCreatorFees(dep: Deployment, coin: Coin & { poolId: `0x${string}` }): Promise<CreatorFees> {
  const hooks = dep.hooks!;
  const key = hookPoolKey(dep, coin);
  const [claim, sweep, config, booked] = await Promise.all([
    // Named senders keep the dry runs out of the shared multicall (see above).
    publicClient.simulateContract({ address: hooks.hook, abi: hookAbi, functionName: "claimCreatorFees", args: [key], account: zeroAddress }),
    publicClient.simulateContract({ address: hooks.locker, abi: hookLockerAbi, functionName: "collectFees", args: [key], account: zeroAddress }),
    publicClient.readContract({ address: hooks.hook, abi: hookAbi, functionName: "launchConfig", args: [coin.poolId] }),
    publicClient.readContract({ address: hooks.hook, abi: hookAbi, functionName: "creatorFees", args: [coin.poolId] }),
  ]);
  const [wallet, shareBps] = config;
  const [unswept, coins] = sweep.result;
  // What the creator's booked share stands for in whole fees, plus the pool's fees still to be swept.
  const eth = (shareBps > 0 ? (booked * 10_000n) / BigInt(shareBps) : 0n) + unswept;
  return { positionId: 0n, locker: hooks.hook, wallet, shareBps, creator: claim.result, eth, coins, hook: { token: coin.token, tokenIs0: coin.tokenIs0 } };
}

/** The creator's part of an ETH-side fee, rounded down the way the locker rounds it. */
export function creatorShare(eth: bigint, shareBps: number): bigint {
  return (eth * BigInt(shareBps)) / 10_000n;
}

/** "70%" from 7000. */
export function shareLabel(shareBps: number): string {
  return `${Number((shareBps / 100).toFixed(2))}%`;
}
