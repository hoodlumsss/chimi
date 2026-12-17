import { useEffect, useState } from "react";
import { zeroAddress, type Address } from "viem";
import { burnerAbi, chimiCoinAbi, coinBurnerAbi, coinRewardsAbi, dexOf, dexesOf, holderRewardsAbi, launchDex, lockerAbi, type Deployment } from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import { BURNS_ITSELF, FIRST_DEX, PLAIN, WITH_FLYWHEEL, choiceShares, splitFromLock, type FeeSplit } from "@/lib/chimi/fee-rules";

export { bpsLabel, splitLine, type FeeSplit } from "@/lib/chimi/fee-rules";

/*
 * Which split applies, for the pages that explain it (fee-rules.ts has the numbers). A coin's real split is on its
 * lock: `readSplit` reads it; `splitFor` is the split a coin launched now would get.
 */

/** Whether launches offer the choice to burn the coin with part of its fees. */
export const hasFeeChoice = (d: Deployment) => !!d.burner;

/** Whether launches offer "Rewards to holders" (the pad is ChimiPadV4). */
export const hasHolderRewards = (d: Deployment) => !!d.holderRewards;

/** The split of a coin launched now. With the fee choice, `burnOwnCoin` and `holderRewards` pick which (both ticked
 *  by default). */
export function splitFor(d: Deployment, burnOwnCoin = true, holderRewards = true): FeeSplit {
  const dex = launchDex(d);
  const fee = dex.fee;
  if (hasHolderRewards(d)) return { fee, ...choiceShares(burnOwnCoin, holderRewards) };
  if (hasFeeChoice(d)) return { fee, ...(burnOwnCoin ? BURNS_ITSELF : PLAIN) };
  const later = !!d.flywheel && dexesOf(d).indexOf(dex) > 0;
  return { fee, ...(later ? WITH_FLYWHEEL : FIRST_DEX) };
}

/** A coin's CoinRewards and the share of it that goes to the coin's burner, or null for a coin without holder rewards. */
export async function readRewards(d: Deployment, token: Address): Promise<{ address: Address; burnBps: number } | null> {
  if (!d.holderRewards) return null;
  const address = await publicClient.readContract({ address: d.holderRewards.address, abi: holderRewardsAbi, functionName: "rewardsOf", args: [token] });
  if (address === zeroAddress) return null;
  const [, , burnBps] = await publicClient.readContract({ address, abi: coinRewardsAbi, functionName: "config" });
  return { address, burnBps };
}

/** A coin's split, read from its lock. */
export async function readSplit(d: Deployment, coin: { token?: Address; positionId?: bigint; uniFactory?: Address; fee?: number }): Promise<FeeSplit> {
  const dex = dexOf(d, coin);
  const fee = coin.fee ?? dex.fee;
  if (coin.positionId === undefined) return { fee, ...FIRST_DEX };
  const base = { address: dex.locker, abi: lockerAbi, args: [coin.positionId] } as const;
  const [creator, staker, lock, rewards] = await Promise.all([
    publicClient.readContract({ ...base, functionName: "creatorSplits" }),
    publicClient.readContract({ ...base, functionName: "stakerSplits" }),
    publicClient.readContract({ ...base, functionName: "locks" }),
    coin.token ? readRewards(d, coin.token) : Promise.resolve(null),
  ]);
  return splitFromLock(
    { creatorBps: creator[1], stakerWallet: staker[0], stakerBps: staker[1], backingWallet: lock[3], backingBps: lock[4] },
    fee,
    { flywheel: d.flywheel?.address, rewards: rewards ?? undefined },
  );
}

export type CoinFees = {
  split: FeeSplit;
  /** For a coin that burns itself: its burner's totals and what is waiting to be spent. */
  burn?: { burner: Address; burned: bigint; spent: bigint; pending: bigint };
  /** For a coin with holder rewards: its CoinRewards, everything shared with holders so far (ETH), and what is
   *  waiting there to be shared (the holders' part of it). */
  rewards?: { address: Address; shared: bigint; waiting: bigint };
};

/** A coin's split as its lock has it, and what its own burn has done so far. Null until read. */
export function useCoinFees(d: Deployment | null | undefined, coin: { token: Address; positionId?: bigint; uniFactory?: Address; fee?: number; preview?: boolean } | null) {
  const [state, setState] = useState<CoinFees | null>(null);
  const token = coin?.token;
  useEffect(() => {
    setState(null);
    if (!d || !coin || coin.preview) return;
    let off = false;
    void (async () => {
      const split = await readSplit(d, coin);
      let burn: CoinFees["burn"];
      if (split.ownBurnBps && d.burner) {
        const burner = await publicClient.readContract({ address: d.burner.address, abi: burnerAbi, functionName: "burnerOf", args: [coin.token] });
        if (burner !== zeroAddress) {
          const base = { address: burner, abi: coinBurnerAbi } as const;
          const [burned, spent, pending] = await Promise.all([
            publicClient.readContract({ ...base, functionName: "totalBurned" }),
            publicClient.readContract({ ...base, functionName: "totalSpent" }),
            publicClient.readContract({ ...base, functionName: "pending" }),
          ]);
          burn = { burner, burned, spent, pending };
        }
      }
      let rewards: CoinFees["rewards"];
      if (split.coinHoldersBps && d.holderRewards) {
        const r = await readRewards(d, coin.token);
        if (r) {
          const [shared, pending] = await Promise.all([
            publicClient.readContract({ address: coin.token, abi: chimiCoinAbi, functionName: "totalRewardsDistributed" }),
            publicClient.readContract({ address: r.address, abi: coinRewardsAbi, functionName: "pending" }),
          ]);
          rewards = { address: r.address, shared, waiting: pending - (pending * BigInt(r.burnBps)) / 10_000n };
        }
      }
      if (!off) setState({ split, burn, rewards });
    })().catch(() => undefined);
    return () => {
      off = true;
    };
  }, [d?.factory, d?.burner?.address, d?.holderRewards?.address, token, coin?.positionId, coin?.uniFactory]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}
