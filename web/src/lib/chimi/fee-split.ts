import { useEffect, useState } from "react";
import { zeroAddress, type Address } from "viem";
import { HOOK_COIN_FEE, burnerAbi, chimiCoinAbi, coinBurnerAbi, coinRewardsAbi, dexOf, dexesOf, hookAbi, holderRewardsAbi, launchDex, lockerAbi, type Deployment } from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import { BURNS_ITSELF, CHIMI_BURN_BPS, FIRST_DEX, OWN_BURN_BPS, PLAIN, WITH_FLYWHEEL, choiceShares, launchShares, splitFromLock, type FeeSplit } from "@/lib/chimi/fee-rules";

export { bpsLabel, splitLine, type FeeSplit } from "@/lib/chimi/fee-rules";

/*
 * Which split applies, for the pages that explain it (fee-rules.ts has the numbers). A coin's real split is on its
 * lock: `readSplit` reads it; `splitFor` is the split a coin launched now would get.
 */

/** Whether new coins launch on Uniswap v4 through Chimi's hook (../hooks). Everything below is then on offer. */
export const hasHookLaunches = (d: Deployment) => !!d.hooks;

/** Whether launches offer the choice to burn the coin with part of its fees. */
export const hasFeeChoice = (d: Deployment) => !!d.burner || hasHookLaunches(d);

/** Whether launches offer "Rewards to holders" (the pad is ChimiPadV4). */
export const hasHolderRewards = (d: Deployment) => !!d.holderRewards || hasHookLaunches(d);

/** Whether a creator picks the holders' share and an anti-snipe time (hook launches, or the pad is ChimiPadV5). */
export const hasLaunchOptions = (d: Deployment) => hasHookLaunches(d) || (!!d.launchOptions && !!d.holderRewards);

/** The holders' share the launch form starts on: what the old "Rewards to holders" box gave. */
export const DEFAULT_HOLDER_BPS = OWN_BURN_BPS;

/** The split of a coin launched now. With the fee choice, `burnOwnCoin` and `holderRewards` pick which (both ticked
 *  by default); where the creator picks the holders' share, `holderRewards` is that share in basis points. */
export function splitFor(d: Deployment, burnOwnCoin = true, holderRewards: boolean | number = true): FeeSplit {
  if (hasHookLaunches(d)) return { fee: HOOK_COIN_FEE, ...launchShares(burnOwnCoin, holderRewards === true ? DEFAULT_HOLDER_BPS : holderRewards === false ? 0 : holderRewards) };
  const dex = launchDex(d);
  const fee = dex.fee;
  if (hasLaunchOptions(d)) return { fee, ...launchShares(burnOwnCoin, holderRewards === true ? DEFAULT_HOLDER_BPS : holderRewards === false ? 0 : holderRewards) };
  if (typeof holderRewards === "number") holderRewards = holderRewards > 0;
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

/** A coin's split, read from its lock (for a hook coin, from the hook, which keeps it per pool). */
export async function readSplit(d: Deployment, coin: { token?: Address; positionId?: bigint; uniFactory?: Address; fee?: number; poolId?: `0x${string}` }): Promise<FeeSplit> {
  if (coin.poolId && d.hooks) {
    const [, creatorBps, , , ownBurnBps, coinHoldersBps] = await publicClient.readContract({ address: d.hooks.hook, abi: hookAbi, functionName: "launchConfig", args: [coin.poolId] });
    // The hook gives the CHIMI burn its 5% and the platform whatever the other shares leave: 15%.
    return { fee: HOOK_COIN_FEE, creatorBps, platformBps: 10_000 - creatorBps - ownBurnBps - coinHoldersBps - CHIMI_BURN_BPS, ownBurnBps, chimiBurnBps: CHIMI_BURN_BPS, holdersBps: 0, coinHoldersBps };
  }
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
export function useCoinFees(d: Deployment | null | undefined, coin: { token: Address; positionId?: bigint; uniFactory?: Address; fee?: number; preview?: boolean; poolId?: `0x${string}` } | null) {
  const [state, setState] = useState<CoinFees | null>(null);
  const token = coin?.token;
  useEffect(() => {
    setState(null);
    if (!d || !coin || coin.preview) return;
    let off = false;
    void (async () => {
      const split = await readSplit(d, coin);
      if (coin.poolId && d.hooks) {
        // A hook coin: the hook does the coin's burn and holds the holders' ETH until it is passed to the coin.
        const base = { address: d.hooks.hook, abi: hookAbi, args: [coin.poolId] } as const;
        const [burned, pending, holders, held, shared] = await Promise.all([
          publicClient.readContract({ ...base, functionName: "coinBurned" }),
          publicClient.readContract({ ...base, functionName: "burnFees" }),
          publicClient.readContract({ ...base, functionName: "holderFees" }),
          publicClient.readContract({ ...base, functionName: "snipeFees" }),
          publicClient.readContract({ address: coin.token, abi: chimiCoinAbi, functionName: "totalRewardsDistributed" }),
        ]);
        const hookBurn = split.ownBurnBps ? { burner: d.hooks.hook, burned, spent: 0n, pending } : undefined;
        // Early-buy (anti-snipe) fees go to holders too, whatever the coin's holders' share is.
        const hookRewards = split.coinHoldersBps || held > 0n || shared > 0n ? { address: d.hooks.hook, shared, waiting: holders + held } : undefined;
        if (!off) setState({ split, burn: hookBurn, rewards: hookRewards });
        return;
      }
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
  }, [d?.factory, d?.burner?.address, d?.holderRewards?.address, d?.hooks?.hook, token, coin?.positionId, coin?.uniFactory, coin?.poolId]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}
