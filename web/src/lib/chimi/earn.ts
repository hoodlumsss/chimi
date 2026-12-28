import { useCallback, useEffect, useState } from "react";
import { BaseError, ContractFunctionRevertedError, parseAbi, type Address, type Hash, type WalletClient } from "viem";
import { erc20Abi, giwaChain } from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import { EMPTY, faucetFor, growth, refusal, type FaucetNow, type Limits, type Position, type Tranche } from "@/lib/chimi/earn-rules";
import { NETWORK, type EarnTranche } from "@/lib/chimi/network";
import { approveExactly, landed } from "@/lib/chimi/tx";

/*
 * The Earn page's chain work: Mulle's vaults on GIWA, read and used through Chimi's own wrapped share tokens
 * (network-rules.ts `earn`). A wrapped share is one of the vault's own shares, held one for one by Mulle's
 * PartnerShareToken, so Chimi never holds anyone's money. A wallet with the right Dojang passes the vault's gate by
 * itself, so there is no signature to fetch and no server in between.
 */

export const EARN = NETWORK.earn;

/** Stand-in tokens for trying the page on a local fork before Chimi has its own: "0xSenior,0xJunior" (docs/EARN.md). */
const STAND_INS = ((import.meta.env.VITE_EARN_TOKENS as string | undefined) ?? "").split(",").map((t) => t.trim());

export const TRANCHES: EarnTranche[] = (EARN?.tranches ?? []).map((t, i) => ({ ...t, token: (STAND_INS[i] as Address) || t.token }));

/** Chimi has a token for every part, so the page takes deposits and the site links to it. */
export const EARN_OPEN = TRANCHES.length > 0 && TRANCHES.every((t) => !!t.token);

const managerAbi = parseAbi([
  "struct Product { uint8 status; uint8 trancheCount; bool paused; address mcAdapter; uint256 minRequest; uint256 poolCash; uint256 owedAssets; uint256 payoutReserve; uint256 depositHold; uint256 payoutAvail; uint256 moveOutCum; uint256 moveInCum; uint256 latestCollectSid; uint256 feeTank; uint256 refundOwed; }",
  "function product(uint64 productId) view returns (Product)",
  "function maxRequest(uint64 productId) view returns (uint256)",
  "function depositGate(uint64 productId) view returns (bool seeded, bool gateSet, bool halted, uint256 seniorCap)",
  "function lastSharePrice(uint64 productId, uint8 tranche) view returns (uint256)",
  "function paused() view returns (bool)",
  "event SettleApplied(uint64 indexed productId, uint256 indexed settlementId, uint256 depositCount, uint256 redeemCount, uint32 chunkIndex, uint32 chunkCount, bytes32[] requestIds)",
]);

const gateAbi = parseAbi(["function isAllowed(address vault, address who) view returns (bool)"]);

/** Mulle's test-money faucet. Its source isn't published: these are read from its code and from claims on GIWA. */
const faucetAbi = parseAbi([
  "function claim(address token, uint256 amount)",
  "function maxPerClaim(address token) view returns (uint256)",
  "function cooldown() view returns (uint256)",
  "function lastClaimAt(address token, address who) view returns (uint256)",
  "error CooldownActive(uint256 until)",
  "error TokenNotSupported()",
]);

/** The vault and Chimi's token share these; the errors are Mulle's own, so a refusal can be explained. */
const vaultAbi = parseAbi([
  "function vault() view returns (address)",
  "function totalAssets() view returns (uint256)",
  "function withdrawFeeBps() view returns (uint16)",
  "function balanceOf(address) view returns (uint256)",
  "function pendingDepositRequest(uint256 requestId, address controller) view returns (uint256)",
  "function claimableDepositRequest(uint256 requestId, address controller) view returns (uint256)",
  "function maxMint(address controller) view returns (uint256)",
  "function pendingRedeemRequest(uint256 requestId, address controller) view returns (uint256)",
  "function claimableRedeemRequest(uint256 requestId, address controller) view returns (uint256)",
  "function maxWithdraw(address controller) view returns (uint256)",
  "function requestDeposit(uint256 assets, address controller, address owner) returns (uint256)",
  "function deposit(uint256 assets, address receiver, address controller) returns (uint256)",
  "function requestRedeem(uint256 shares, address controller, address owner) returns (uint256)",
  "function redeem(uint256 shares, address receiver, address controller) returns (uint256)",
  "error NotAllowed(address who)",
  "error NotVault()",
  "error BelowMinRequest()",
  "error AboveMaxRequest(uint256 assets, uint256 maxRequest)",
  "error SeniorCapReached(uint256 cap)",
  "error DepositsHalted()",
  "error NotSeeded()",
  "error GateNotSet()",
  "error BadProductStatus(uint64 productId, uint8 status)",
  "error Paused()",
  "error NoFeeTank(uint64 productId, uint256 need, uint256 have)",
  "error NotSettled()",
  "error NothingClaimable()",
  "error ClaimMismatch()",
]);

export type VaultNow = { price?: bigint; assets?: bigint; withdrawFeeBps?: number };

type Now = {
  limits?: Limits;
  vaults: Partial<Record<Tranche, VaultNow>>;
  /** Chimi's tokens answer for the vaults they should. False stops deposits: money must not go to a wrong address. */
  tokensRight?: boolean;
};

type Mine = { of?: string; balance?: bigint; allowed?: boolean; faucet?: FaucetNow; places?: Partial<Record<Tranche, Position>> };

const visible = () => typeof document === "undefined" || document.visibilityState === "visible";
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function readVault(): Promise<Now> {
  const e = EARN!;
  const m = { address: e.manager, abi: managerAbi } as const;
  const [product, max, gate, stopped, ...rest] = await Promise.all([
    publicClient.readContract({ ...m, functionName: "product", args: [e.productId] }),
    publicClient.readContract({ ...m, functionName: "maxRequest", args: [e.productId] }),
    publicClient.readContract({ ...m, functionName: "depositGate", args: [e.productId] }),
    publicClient.readContract({ ...m, functionName: "paused" }),
    ...TRANCHES.map(async (t, i) => {
      const [price, assets, fee, vault] = await Promise.all([
        publicClient.readContract({ ...m, functionName: "lastSharePrice", args: [e.productId, i] }),
        publicClient.readContract({ address: t.vault, abi: vaultAbi, functionName: "totalAssets" }),
        publicClient.readContract({ address: t.vault, abi: vaultAbi, functionName: "withdrawFeeBps" }),
        t.token ? publicClient.readContract({ address: t.token, abi: vaultAbi, functionName: "vault" }).catch(() => undefined) : undefined,
      ]);
      return { key: t.key, now: { price, assets, withdrawFeeBps: fee } satisfies VaultNow, right: !!vault && same(vault, t.vault) };
    }),
  ]);
  const [seeded, gateSet, halted, seniorRoom] = gate;
  const paused = stopped || product.paused || product.status !== 2;
  return {
    limits: { min: product.minRequest, max, seniorRoom, paused, taking: !paused && seeded && gateSet && !halted },
    vaults: Object.fromEntries(rest.map((r) => [r.key, r.now])),
    tokensRight: rest.every((r) => r.right),
  };
}

async function readFaucet(who: Address): Promise<FaucetNow | undefined> {
  const { address: token, faucet } = EARN!.asset;
  if (!faucet) return undefined;
  const at = { address: faucet, abi: faucetAbi } as const;
  const [max, cooldown, last, stock] = await Promise.all([
    publicClient.readContract({ ...at, functionName: "maxPerClaim", args: [token] }),
    publicClient.readContract({ ...at, functionName: "cooldown" }),
    publicClient.readContract({ ...at, functionName: "lastClaimAt", args: [token, who] }),
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [faucet] }),
  ]);
  return faucetFor({ max, stock, last, cooldown, now: Math.floor(Date.now() / 1000) });
}

async function readMine(who: Address): Promise<Mine> {
  const e = EARN!;
  const [balance, allowed, faucet, ...places] = await Promise.all([
    publicClient.readContract({ address: e.asset.address, abi: erc20Abi, functionName: "balanceOf", args: [who] }),
    publicClient.readContract({ address: e.gate, abi: gateAbi, functionName: "isAllowed", args: [TRANCHES[0]!.vault, who] }),
    // An extra: without it the page only doesn't offer test money.
    readFaucet(who).catch(() => undefined),
    ...TRANCHES.map(async (t): Promise<[Tranche, Position]> => {
      if (!t.token) return [t.key, EMPTY];
      const at = { address: t.token, abi: vaultAbi } as const;
      const [shares, depositing, filled, sharesReady, withdrawing, cashed, assetsReady] = await Promise.all([
        publicClient.readContract({ ...at, functionName: "balanceOf", args: [who] }),
        publicClient.readContract({ ...at, functionName: "pendingDepositRequest", args: [0n, who] }),
        publicClient.readContract({ ...at, functionName: "claimableDepositRequest", args: [0n, who] }),
        publicClient.readContract({ ...at, functionName: "maxMint", args: [who] }),
        publicClient.readContract({ ...at, functionName: "pendingRedeemRequest", args: [0n, who] }),
        publicClient.readContract({ ...at, functionName: "claimableRedeemRequest", args: [0n, who] }),
        publicClient.readContract({ ...at, functionName: "maxWithdraw", args: [who] }),
      ]);
      return [t.key, { shares, depositing, filled, sharesReady, withdrawing, cashed, assetsReady }];
    }),
  ]);
  return { of: who, balance, allowed, faucet, places: Object.fromEntries(places) };
}

/**
 * Runs `read` now and then every `every` ms while the page is in view, and as soon as it comes back into view. `read`
 * says whether it got everything: when it didn't (GIWA's public node turns calls away when it's busy) it runs again in a
 * few seconds, so a page that opened at a bad moment doesn't sit empty until the next round. Returns the way to stop.
 */
function keepReading(read: () => Promise<boolean>, every: number): () => void {
  let off = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    clearTimeout(timer);
    if (off || running || !visible()) return;
    running = true;
    const all = await read().catch(() => false);
    running = false;
    if (!off) timer = setTimeout(run, all ? every : Math.min(every, 5_000));
  };
  const seen = () => void run();
  seen();
  document.addEventListener("visibilitychange", seen);
  return () => {
    off = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", seen);
  };
}

/** The vault and this wallet's place in it, read again every 20 seconds while the page is in view. */
export function useEarn(account: Address | undefined) {
  const [now, setNow] = useState<Now>({ vaults: {} });
  const [mine, setMine] = useState<Mine>({});
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!EARN) return;
    let off = false;
    const stop = keepReading(async () => {
      const [vault, wallet] = await Promise.allSettled([readVault(), account ? readMine(account) : Promise.resolve<Mine>({})]);
      if (off) return true;
      // What a busy node wouldn't answer keeps its last value, so numbers don't blink out.
      if (vault.status === "fulfilled") setNow(vault.value);
      if (wallet.status === "fulfilled") setMine(wallet.value);
      const all = vault.status === "fulfilled" && wallet.status === "fulfilled";
      setFailed(!all);
      return all;
    }, 20_000);
    return () => {
      off = true;
      stop();
    };
  }, [account, tick]);

  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { ...now, mine: account && mine.of === account ? mine : {}, failed, refresh };
}

const WEEK = 7n * 86_400n;
/** The last settlement is looked for in steps of the most blocks GIWA's node searches at once, back about eight hours. */
const LOG_BLOCKS = 10_000n;
const LOG_STEPS = 3;

/** The block of the vault's last settlement, or undefined if there was none in that time. Throws if the node won't say. */
async function lastSettledBlock(head: bigint): Promise<bigint | undefined> {
  const e = EARN!;
  for (let i = 0n; i < LOG_STEPS; i++) {
    const toBlock = head - i * LOG_BLOCKS;
    if (toBlock < 0n) return undefined;
    const fromBlock = toBlock > LOG_BLOCKS ? toBlock - LOG_BLOCKS + 1n : 0n;
    const logs = await publicClient.getContractEvents({ address: e.manager, abi: managerAbi, eventName: "SettleApplied", args: { productId: e.productId }, fromBlock, toBlock });
    const last = logs.at(-1);
    if (last) return last.blockNumber;
  }
  return undefined;
}

/** What changes slowly: each part's growth over the last 7 days, and when the vault last settled (unix seconds). */
export function useEarnHistory() {
  const [week, setWeek] = useState<Partial<Record<Tranche, number>>>({});
  const [settledAt, setSettledAt] = useState<number>();
  useEffect(() => {
    const e = EARN;
    if (!e) return;
    let off = false;
    const stop = keepReading(async () => {
      const head = await publicClient.getBlock();
      const price = (i: number, blockNumber?: bigint) => publicClient.readContract({ address: e.manager, abi: managerAbi, functionName: "lastSharePrice", args: [e.productId, i], blockNumber });
      const [grown, settled] = await Promise.allSettled([
        Promise.all(TRANCHES.map(async (t, i) => [t.key, growth(await price(i), await price(i, head.number > WEEK ? head.number - WEEK : 0n))] as const)),
        lastSettledBlock(head.number).then((n) => (n === undefined ? undefined : publicClient.getBlock({ blockNumber: n }))),
      ]);
      if (off) return true;
      if (grown.status === "fulfilled") setWeek(Object.fromEntries(grown.value.filter(([, g]) => g !== undefined)));
      if (settled.status === "fulfilled" && settled.value) setSettledAt(Number(settled.value.timestamp));
      return grown.status === "fulfilled" && settled.status === "fulfilled";
    }, 120_000);
    return () => {
      off = true;
      stop();
    };
  }, []);
  return { week, settledAt };
}

/** Mulle's reason when a call would be refused, in plain words; else the error as it came. */
function explain(err: unknown): Error {
  const reverted = err instanceof BaseError ? err.walk((e) => e instanceof ContractFunctionRevertedError) : null;
  const said = reverted instanceof ContractFunctionRevertedError ? refusal(reverted.data?.errorName, { dojang: EARN!.dojang }) : undefined;
  return said ? new Error(said) : err instanceof Error ? err : new Error("The vault didn’t answer. Try again in a moment.");
}

/** Chimi's token for a part, once it has answered that it is for that vault: nothing is approved or sent before that. */
async function entryOf(key: Tranche): Promise<Address> {
  const t = TRANCHES.find((x) => x.key === key);
  if (!EARN || !t?.token) throw new Error("Deposits aren’t open yet.");
  const vault = await publicClient.readContract({ address: t.token, abi: vaultAbi, functionName: "vault" }).catch(() => undefined);
  if (!vault) throw new Error("Couldn’t check the vault just now. Try again in a moment.");
  if (!same(vault, t.vault)) throw new Error("Chimi’s token for this vault doesn’t match it, so nothing was sent.");
  return t.token;
}

type By = { client: WalletClient; who: Address };

/** Takes test money from Mulle's faucet: as much as it gives in one go. */
export async function claimTestMoney({ client, who }: By): Promise<{ hash: Hash; amount: bigint }> {
  const { address: token, faucet } = EARN!.asset;
  if (!faucet) throw new Error("There’s no faucet on this network.");
  const now = await readFaucet(who).catch(() => {
    throw new Error("The faucet didn’t answer. Try again in a moment.");
  });
  if (!now) throw new Error("The faucet is empty right now.");
  const call = { account: who, address: faucet, abi: faucetAbi, functionName: "claim", args: [token, now.amount] } as const;
  await publicClient.simulateContract(call).catch((err) => Promise.reject(explain(err)));
  const hash = await client.writeContract({ ...call, chain: giwaChain });
  return { hash: (await landed(hash, "The claim failed on-chain, so nothing arrived.")).transactionHash, amount: now.amount };
}

/** Asks to put `assets` into a part: an approval for just that amount, then the request. */
export async function requestDeposit({ client, who }: By, key: Tranche, assets: bigint): Promise<Hash> {
  const entry = await entryOf(key);
  await approveExactly({ client, who, token: EARN!.asset.address, spender: entry, amount: assets, then: "nothing was deposited" });
  const call = { account: who, address: entry, abi: vaultAbi, functionName: "requestDeposit", args: [assets, who, who] } as const;
  // Run dry first, so a refusal is explained here instead of costing gas.
  await publicClient.simulateContract(call).catch((err) => Promise.reject(explain(err)));
  const hash = await client.writeContract({ ...call, chain: giwaChain });
  return (await landed(hash, "The deposit failed on-chain, so your USDC is still in your wallet.")).transactionHash;
}

/** Asks to cash `shares` in. They are the wallet's own, handed over by the token itself, so there is nothing to approve. */
export async function requestWithdraw({ client, who }: By, key: Tranche, shares: bigint): Promise<Hash> {
  const entry = await entryOf(key);
  const call = { account: who, address: entry, abi: vaultAbi, functionName: "requestRedeem", args: [shares, who, who] } as const;
  await publicClient.simulateContract(call).catch((err) => Promise.reject(explain(err)));
  const hash = await client.writeContract({ ...call, chain: giwaChain });
  return (await landed(hash, "The withdrawal failed on-chain, so you still hold your shares.")).transactionHash;
}

/** Takes what has settled: the shares of a filled deposit, or the money of a filled withdrawal. All of it, as Mulle requires. */
export async function claimSettled({ client, who }: By, key: Tranche, what: "deposit" | "withdraw"): Promise<Hash> {
  const entry = await entryOf(key);
  const ready = await publicClient.readContract({ address: entry, abi: vaultAbi, functionName: what === "deposit" ? "claimableDepositRequest" : "claimableRedeemRequest", args: [0n, who] });
  if (ready === 0n) throw new Error(refusal("NothingClaimable", { dojang: EARN!.dojang }));
  const call = { account: who, address: entry, abi: vaultAbi, functionName: what === "deposit" ? "deposit" : "redeem", args: [ready, who, who] } as const;
  await publicClient.simulateContract(call).catch((err) => Promise.reject(explain(err)));
  const hash = await client.writeContract({ ...call, chain: giwaChain });
  return (await landed(hash, "The claim failed on-chain, so it’s still waiting for you.")).transactionHash;
}
