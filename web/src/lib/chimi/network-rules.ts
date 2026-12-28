/** A 0x address (viem's `Address`, without importing it). */
type Address = `0x${string}`;

/*
 * The chains Chimi can run on. `public/deployments.json` says which one a build uses (its chainId, picked in
 * network.ts); this file says everything else about each chain the app needs: its name, node, explorer, and GIWA's
 * identity contracts there. Moving Chimi to another chain is a new deployments.json plus that chain's entry here
 * (docs/MAINNET.md). It imports nothing, so it can be tested on its own.
 */

export type Network = {
  id: number;
  /** As the app says it: "GIWA Sepolia", "GIWA". */
  name: string;
  /** Test money only: the app says so, and points to faucets. */
  testnet: boolean;
  /** The public node. VITE_GIWA_RPC (browser) and GIWA_RPC (server) point elsewhere, such as a local fork. */
  rpc: string;
  explorer: { name: string; url: string };
  multicall3: Address;
  /**
   * Dojang: GIWA's "verified person" attestations, read through DojangScroll. Attesters are the issuers whose Verified
   * Address counts; `issueUrl` is where a wallet gets one. Absent: nobody shows as verified, and points (which only
   * Dojang wallets earn) earn nothing.
   */
  dojang?: { scroll: Address; attesters: { id: `0x${string}`; name: string }[]; issueUrl: string };
  /** up.id: Upbit's names on GIWA. Absent: wallets show as 0x…. */
  upId?: { registry: Address };
  /**
   * The Ethereum chain GIWA settles on, and GIWA's own (native) bridge there: the L1StandardBridge from GIWA's contract
   * list (docs.giwa.io/network-information/contracts). The Bridge page sends ETH through it to the same address on GIWA.
   * Absent: no Bridge page. VITE_L1_RPC (browser) points `rpc` elsewhere, such as a local fork.
   */
  l1?: {
    id: number;
    name: string;
    rpc: string;
    explorer: { name: string; url: string };
    standardBridge: Address;
    /** GIWA's own bridge app, for the way back (withdrawals take about 7 days). */
    officialBridgeUrl: string;
  };
  /** The Earn page's vault. Absent: no Earn page. */
  earn?: EarnVault;
};

/**
 * A partner's vault the Earn page offers: Mulle's, in two parts (tranches) that share one pool of assets. People deposit
 * through Chimi's own wrapped share token for each part, which Mulle deployed when it registered Chimi as a partner:
 * that is what counts a deposit as Chimi's. Without both `token`s the page shows the vault but takes no deposits, and
 * nothing links to it (docs/EARN.md).
 */
export type EarnVault = {
  provider: { name: string; url: string; docs: string };
  /** What the pool holds, as people read it. */
  name: string;
  productId: bigint;
  /** Mulle's Manager on this chain: limits, prices and settlements. */
  manager: Address;
  /** Who may deposit or withdraw (InvestorGate.isAllowed). On GIWA: wallets with a Dojang from the gate's attester. */
  gate: Address;
  /** Which Dojang the gate takes, as people know it. */
  dojang: string;
  asset: { address: Address; symbol: string; decimals: number; /** Hands out some for free on a testnet (Mulle's faucet). */ faucet?: Address };
  tranches: EarnTranche[];
};

export type EarnTranche = {
  key: "senior" | "junior";
  name: string;
  /** Mulle's vault for this part. */
  vault: Address;
  /** Chimi's wrapped share token for it (Mulle's PartnerShareToken). */
  token?: Address;
  /** A fixed yearly rate, in percent, where the part has one. */
  fixedRate?: number;
};

const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

export const GIWA_SEPOLIA: Network = {
  id: 91342,
  name: "GIWA Sepolia",
  testnet: true,
  rpc: "https://sepolia-rpc.giwa.io",
  explorer: { name: "GIWA Sepolia", url: "https://sepolia-explorer.giwa.io" },
  multicall3: MULTICALL3,
  dojang: {
    scroll: "0xd5077b67dcb56caC8b270C7788FC3E6ee03F17B9",
    attesters: [
      { id: "0xd99b42e778498aa3c9c1f6a012359130252780511687a35982e8e52735453034", name: "Upbit Korea" },
      // On Sepolia the GIWA faucet issues test attestations too.
      { id: "0xaa92f8c143657dde575de430aecaea6ca91f2e6072339b16932d426895d8d678", name: "GIWA testnet faucet" },
    ],
    // Issue Dojang on the GIWA Sepolia Playground (0.001 ETH plus gas). It moved here from playground.giwa.io.
    issueUrl: "https://sepolia-playground.giwa.io/",
  },
  upId: { registry: "0x091D00004f21eb2Fc30964A8a4995692d9b49628" },
  // From GIWA's contract list (L1 contracts, Sepolia). Checked on 2026-11-27: the bridge's OTHER_BRIDGE is GIWA's
  // L2StandardBridge (0x4200…0010), its messenger's portal is the listed OptimismPortal, and it isn't paused.
  l1: {
    id: 11155111,
    name: "Ethereum Sepolia",
    rpc: "https://ethereum-sepolia-rpc.publicnode.com",
    explorer: { name: "Etherscan", url: "https://sepolia.etherscan.io" },
    standardBridge: "0x77b2ffc0F57598cAe1DB76cb398059cF5d10A7E7",
    officialBridgeUrl: "https://sepolia-bridge.giwa.io/",
  },
  // From mulle.io/docs/deployed-contracts (product 0x…0004, GIWA USDC). Checked on-chain on 2026-12-27: both vaults hold
  // this USDC, belong to this Manager and ask this gate, and the gate takes the GIWA testnet faucet's Dojang only.
  earn: {
    provider: { name: "Mulle", url: "https://mulle.io", docs: "https://mulle.io/docs/contract" },
    name: "Brazil Government Bond",
    productId: 0x0000000400000004n,
    manager: "0x6581f7580D0367dC1f256227683414ef0A2940eA",
    gate: "0x32D0B92a4eC3c652012b1e2a9faDd178f889d116",
    dojang: "GIWA testnet",
    asset: { address: "0xC7aA29e2FcB71c6396650F8Cc76dDA20714A5814", symbol: "USDC", decimals: 6, faucet: "0x4c7D25d35cC3ae1B5e654a049919Af3ADc36b06E" },
    tranches: [
      { key: "senior", name: "Senior", vault: "0xDdC5d0983D8fc687Ed3A4cf4e0E95410c0A48476", token: "0x5D5e05b1fE0D5FA11E4C6Adf51C2B28478F213A1", fixedRate: 8 },
      { key: "junior", name: "Junior", vault: "0x1BB6a1239a0Dd2711C7030774A9e482a659556F4", token: "0xF63386506cB3bed68959BfEf58460b5E328101aD" },
    ],
  },
};

/*
 * GIWA mainnet: not live yet. On 2026-11-20 docs.giwa.io/get-started/connect-to-giwa said "GIWA 메인넷은 현재 개발 중이에요"
 * (under development) and listed only Sepolia. When it launches, add its entry to NETWORKS with values from that page
 * and GIWA's Dojang/up.id docs only: a look-alike "GIWA mainnet" with fake RPCs and a bridge that drained users has
 * been seen before. Leave out Dojang or up.id if GIWA hasn't put them on mainnet yet.
 *
 *   { id: <chain id>, name: "GIWA", testnet: false, rpc: "<official RPC>",
 *     explorer: { name: "GIWA", url: "<official explorer>" }, multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
 *     dojang: { scroll: "<DojangScroll>", attesters: [{ id: "<Upbit Korea attester id>", name: "Upbit Korea" }],
 *               issueUrl: "<where to get a Dojang>" },
 *     upId: { registry: "<up.id registry>" },
 *     l1: { id: 1, name: "Ethereum", rpc: "<an Ethereum mainnet RPC>", explorer: { name: "Etherscan", url: "https://etherscan.io" },
 *           standardBridge: "<L1StandardBridge from GIWA's mainnet contract list>", officialBridgeUrl: "<GIWA's bridge>" } }
 *
 * Check multicall3 has code there before relying on it. For `l1`, check the bridge's OTHER_BRIDGE() is
 * 0x4200000000000000000000000000000000000010 and its messenger's portal() is GIWA's listed OptimismPortal: the Bridge
 * page turns on with this entry, so a wrong address here sends people's ETH somewhere else.
 */

/** A local chain for rehearsing a deploy (contracts/script/DeployChimiMainnet.s.sol on anvil). No GIWA identity. */
export const LOCAL: Network = {
  id: 31337,
  name: "Local chain",
  testnet: true,
  rpc: "http://127.0.0.1:8545",
  explorer: { name: "No explorer", url: "" },
  multicall3: MULTICALL3,
};

export const NETWORKS: readonly Network[] = [GIWA_SEPOLIA, LOCAL];

/** The network a deployment file belongs to. Throws for a chain this file doesn't describe, so the app stops on load instead of guessing. */
export function networkOf(chainId: number, known: readonly Network[] = NETWORKS): Network {
  const found = known.find((n) => n.id === chainId);
  if (!found) throw new Error(`deployments.json is for chain ${chainId}, which web/src/lib/chimi/network.ts doesn't describe. Add it there first (docs/MAINNET.md).`);
  return found;
}

