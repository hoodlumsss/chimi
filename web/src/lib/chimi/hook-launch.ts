import { parseAbi, zeroAddress, type Address } from "viem";
import { hookLauncherAbi, type Deployment } from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import { startMcapFrom } from "@/lib/chimi/hook-rules";

const padAbi = parseAbi(["function launchVirtualQuote() view returns (uint256)"]);

/**
 * The market cap a hook coin opens at, in wei. The launcher takes it per launch; Chimi sends the first pad's own
 * opening price, read from the pad, so a coin opens at the same place whichever way it launched and the owner still
 * moves it in one spot. If the pad can't be read, the price it had when hook launches were built is used.
 */
export async function hookStartMcap(d: Deployment): Promise<bigint> {
  const virtualQuote = await publicClient.readContract({ address: d.factory, abi: padAbi, functionName: "launchVirtualQuote" }).catch(() => undefined);
  return startMcapFrom(virtualQuote);
}

/**
 * The coins a first buy of `eth` gets at a hook launch, worked out by the launcher itself (after the hook's fee and
 * the pool's). Undefined when it can't be read; the form then shows its own estimate.
 */
export async function hookFirstBuy(d: Deployment, eth: bigint, creator?: Address): Promise<bigint | undefined> {
  if (!d.hooks || eth <= 0n) return undefined;
  const params = { name: "Coin", symbol: "COIN", metadataURI: "", startMcapWei: await hookStartMcap(d), lockCliff: 0n, lockVesting: 0n, burnOwnCoin: true, holderRewardBps: 0, antiSnipeSeconds: 0 };
  return publicClient
    .readContract({ address: d.hooks.launcher, abi: hookLauncherAbi, functionName: "quoteLaunch", args: [params, creator ?? zeroAddress, eth] })
    .then((quote) => quote[3])
    .catch(() => undefined);
}

/** A new hook coin's opening limit: for `seconds` after launch no wallet may hold more than `bps` of the supply. */
export type LaunchWindow = { seconds: number; bps: number };

/** The launcher's setting when hook launches were built: one minute, 1%. */
export const USUAL_WINDOW: LaunchWindow = { seconds: 60, bps: 100 };

/** The opening limit new launches get right now (the owner can change it for later launches). */
export async function hookWindow(d: Deployment): Promise<LaunchWindow> {
  if (!d.hooks) return USUAL_WINDOW;
  const at = { address: d.hooks.launcher, abi: hookLauncherAbi } as const;
  return Promise.all([publicClient.readContract({ ...at, functionName: "windowDuration" }), publicClient.readContract({ ...at, functionName: "windowMaxWalletBps" })])
    .then(([seconds, bps]) => ({ seconds: Number(seconds), bps }))
    .catch(() => USUAL_WINDOW);
}
