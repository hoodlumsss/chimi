/**
 * What Chimi has paid its creators so far (lib/chimi/creator-rewards-rules.ts): every FeesCollected log on each DEX's
 * locker, from the chain's Blockscout indexer (the public RPC only answers ~10k blocks of logs at a time), with each
 * swept position's creator share and ETH side read from the chain. The figure is kept for a couple of minutes, since
 * sweeps come about once a day.
 */
import { createPublicClient, decodeAbiParameters, http, toEventSelector, type Address, type PublicClient } from "viem";
import deploymentJson from "../../public/deployments.json";
import { dexesOf, giwaChain, lockerAbi, positionManagerAbi, type Deployment } from "@/lib/chimi/chain";
import { readExplorerLogs } from "@/lib/chimi/explorer";
import { paidToCreators, positionKey, type PositionTerms, type Sweep } from "@/lib/chimi/creator-rewards-rules";
import { env } from "@/server/env";

const deployment = deploymentJson as Deployment;
const FEES_COLLECTED = toEventSelector("event FeesCollected(uint256 indexed tokenId, address indexed to, uint256 amount0, uint256 amount1)");
/** Hook coins (../hooks) pay a creator when the fees are claimed, and the hook's own log says how much. */
const CREATOR_FEES_CLAIMED = toEventSelector("event CreatorFeesClaimed(bytes32 indexed poolId, address indexed to, uint256 amount)");
const KEEP_MS = 120_000;

export type CreatorRewards = {
  /** Wei paid to creators, as a decimal string. */
  paidWei: string;
  /** Sweeps counted, and the positions they swept. */
  sweeps: number;
  positions: number;
  at: number;
};

let kept: { value: CreatorRewards; at: number } | undefined;
let reading: Promise<CreatorRewards> | undefined;

export async function creatorRewardsPaid(): Promise<CreatorRewards> {
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.value;
  reading ??= read()
    .then((value) => {
      kept = { value, at: Date.now() };
      return value;
    })
    .finally(() => {
      reading = undefined;
    });
  return reading;
}

/** Every FeesCollected log on one locker. */
async function sweepsOf(locker: Address): Promise<Sweep[]> {
  return (await readExplorerLogs(locker, FEES_COLLECTED, 0n, "latest")).map((log) => {
    const [amount0, amount1] = decodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], log.data);
    return { locker, positionId: BigInt(log.topics[1]!), amount0, amount1 };
  });
}

/** Every creator claim at the hook: how many, and the wei paid. */
async function hookClaims(): Promise<{ paid: bigint; claims: number; pools: number }> {
  const hooks = deployment.hooks;
  if (!hooks) return { paid: 0n, claims: 0, pools: 0 };
  const logs = await readExplorerLogs(hooks.hook, CREATOR_FEES_CLAIMED, BigInt(hooks.block), "latest");
  const paid = logs.reduce((sum, log) => sum + decodeAbiParameters([{ type: "uint256" }], log.data)[0], 0n);
  return { paid, claims: logs.length, pools: new Set(logs.map((log) => log.topics[1])).size };
}

async function read(): Promise<CreatorRewards> {
  const client = createPublicClient({ chain: giwaChain, transport: http(env("GIWA_RPC") || undefined, { batch: true }) }) as PublicClient;
  // The DEXes' lockers, each with the position manager whose ids it holds.
  const dexes = [...new Map(dexesOf(deployment).map((d) => [d.locker.toLowerCase(), d])).values()];
  const [sweeps, hooked] = await Promise.all([Promise.all(dexes.map((d) => sweepsOf(d.locker))).then((found) => found.flat()), hookClaims()]);

  const swept = [...new Map(sweeps.map((s) => [positionKey(s.locker, s.positionId), s])).values()];
  const managerOf = new Map(dexes.map((d) => [d.locker.toLowerCase(), d.positionManager]));
  const reads = await client.multicall({
    allowFailure: false,
    contracts: swept.flatMap((s) => [
      { address: s.locker as Address, abi: lockerAbi, functionName: "creatorSplits", args: [s.positionId] } as const,
      { address: managerOf.get(s.locker.toLowerCase())!, abi: positionManagerAbi, functionName: "positions", args: [s.positionId] } as const,
    ]),
  });
  const weth = deployment.weth.toLowerCase();
  const terms = new Map<string, PositionTerms>();
  swept.forEach((s, i) => {
    const [, creatorBps] = reads[i * 2] as readonly [Address, number];
    const position = reads[i * 2 + 1] as readonly unknown[];
    const token0 = String(position[2]).toLowerCase();
    const token1 = String(position[3]).toLowerCase();
    if (token0 !== weth && token1 !== weth) return;
    terms.set(positionKey(s.locker, s.positionId), { creatorBps, ethIs0: token0 === weth });
  });

  return { paidWei: (paidToCreators(sweeps, terms) + hooked.paid).toString(), sweeps: sweeps.length + hooked.claims, positions: swept.length + hooked.pools, at: Date.now() };
}
