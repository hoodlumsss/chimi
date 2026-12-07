/**
 * What Chimi has paid its creators so far (lib/chimi/creator-rewards-rules.ts): every FeesCollected log on each DEX's
 * locker, from the chain's Blockscout indexer (the public RPC only answers ~10k blocks of logs at a time), with each
 * swept position's creator share and ETH side read from the chain. The figure is kept for a couple of minutes, since
 * sweeps come about once a day.
 */
import { createPublicClient, decodeAbiParameters, http, toEventSelector, type Address, type Hex, type PublicClient } from "viem";
import deploymentJson from "../../public/deployments.json";
import { dexesOf, giwaChain, lockerAbi, positionManagerAbi, type Deployment } from "@/lib/chimi/chain";
import { paidToCreators, positionKey, type PositionTerms, type Sweep } from "@/lib/chimi/creator-rewards-rules";
import { env } from "@/server/env";

const deployment = deploymentJson as Deployment;
const FEES_COLLECTED = toEventSelector("event FeesCollected(uint256 indexed tokenId, address indexed to, uint256 amount0, uint256 amount1)");
const PAGE = 1000;
const MAX_PAGES = 30;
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

type ExplorerLog = { topics: (Hex | null)[]; data: Hex };

/** Every FeesCollected log on one locker. */
async function sweepsOf(locker: Address): Promise<Sweep[]> {
  const sweeps: Sweep[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `${giwaChain.blockExplorers.default.url}/api?module=logs&action=getLogs&address=${locker}&topic0=${FEES_COLLECTED}&fromBlock=0&toBlock=latest&page=${page}&offset=${PAGE}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`explorer ${res.status}`);
    const body = (await res.json()) as { message?: string; result?: ExplorerLog[] | string };
    if (!Array.isArray(body.result)) {
      if (body.message && /no (records|logs) found/i.test(body.message)) break;
      throw new Error(body.message || "explorer error");
    }
    for (const log of body.result) {
      const [amount0, amount1] = decodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], log.data);
      sweeps.push({ locker, positionId: BigInt(log.topics[1]!), amount0, amount1 });
    }
    if (body.result.length < PAGE) break;
    if (page === MAX_PAGES) throw new Error("too many sweeps for the explorer window");
  }
  return sweeps;
}

async function read(): Promise<CreatorRewards> {
  const client = createPublicClient({ chain: giwaChain, transport: http(env("GIWA_RPC") || undefined, { batch: true }) }) as PublicClient;
  // The DEXes' lockers, each with the position manager whose ids it holds.
  const dexes = [...new Map(dexesOf(deployment).map((d) => [d.locker.toLowerCase(), d])).values()];
  const sweeps = (await Promise.all(dexes.map((d) => sweepsOf(d.locker)))).flat();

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

  return { paidWei: paidToCreators(sweeps, terms).toString(), sweeps: sweeps.length, positions: swept.length, at: Date.now() };
}
