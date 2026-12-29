import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  createWalletClient,
  custom,
  encodeFunctionData,
  formatEther,
  getAddress,
  multicall3Abi,
  numberToHex,
  parseAbi,
  parseEther,
  parseEventLogs,
  type Address,
  type EIP1193Provider,
  type WalletClient,
} from "viem";
import {
  POOL_FEE,
  ROUTER_KEEPS,
  chimiCoinAbi,
  creatorLockAbi,
  dexOf,
  erc20Abi,
  factoryAbi,
  giwaChain,
  hookAbi,
  hookLauncherAbi,
  hookPoolKey,
  hookRouterAbi,
  WALLET_LIMIT_SELECTOR,
  isDeployed,
  lockerAbi,
  routerAbi,
  wethAbi,
  type Deployment,
  tipsAbi,
} from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import { antiSnipeNow, hookGuard, readAntiSnipe } from "@/lib/chimi/anti-snipe";
import { clockText, cutLabel, keptLabel } from "@/lib/chimi/launch-rules";
import { bridgeAbi, l1Chain, l1Client } from "@/lib/chimi/bridge";
import { CHIMI_TAG, DEPOSIT_L2_GAS, checkOwnerOnGiwa } from "@/lib/chimi/bridge-rules";
import { forgetPass } from "@/lib/chimi/comments";
import { claimSettled, claimTestMoney, requestDeposit, requestWithdraw } from "@/lib/chimi/earn";
import type { Tranche } from "@/lib/chimi/earn-rules";
import { claimedBy, type Claimed } from "@/lib/chimi/claim-rules";
import type { LockedPosition } from "@/lib/chimi/fees";
import { ethText } from "@/lib/chimi/format";
import { NETWORK } from "@/lib/chimi/network";
import { isHookCoin, loadCoins, short, type Coin } from "@/lib/chimi/market";
import { hookStartMcap } from "@/lib/chimi/hook-launch";
import { WALLET_LIMIT_NOTE, hitWalletLimit } from "@/lib/chimi/hook-rules";
import { previewCoins } from "@/lib/chimi/mocks";
import { approveExactly, landed } from "@/lib/chimi/tx";
import { activeProvider, chooseAccounts, findWallets, forgetSite, lastWallet, moveToChain, setActiveWallet, type FoundWallet } from "@/lib/chimi/wallets";
import { WalletPicker } from "@/components/chimi/wallet-picker";

type ChimiContext = {
  deployment: Deployment | null;
  live: boolean;
  coins: Coin[];
  /** True until the factory has answered once. Pages show placeholders instead of an empty board. */
  loading: boolean;
  preview: boolean;
  note: string;
  account?: Address;
  /**
   * Connects a wallet: the user picks one when more than one is installed, then picks the account in the wallet's own
   * chooser. Closing the picker throws "Connection cancelled."
   */
  connect: () => Promise<{ who: Address; client: WalletClient } | undefined>;
  /** Forgets the wallet on this site until Connect is pressed again, and asks the wallet to forget the site. */
  disconnect: () => void;
  /** Asks the wallet to move to Chimi's network (lib/chimi/network.ts) if it is on another one. */
  ensureChain: () => Promise<void>;
  refresh: () => Promise<void>;
  /** `burnOwnCoin`: 10% of the coin's ETH fees buy it back and burn it. Only where the pad offers the choice. */
  /**
   * `lock`: lock the first buy for the creator in the public creator lock (cliff and vesting in seconds). Only where the
   * pad offers it (deployment.creatorLock) and with a first buy.
   */
  createCoin: (
    name: string,
    symbol: string,
    firstBuy: string,
    burnOwnCoin?: boolean,
    lock?: { cliff: number; vesting: number },
    holderRewards?: boolean,
    /**
     * Where the pad is ChimiPadV5 (deployment.launchOptions): the holders' share of the ETH fees in basis points
     * (it replaces `holderRewards`), and how long the anti-snipe fall lasts in seconds (0 for none).
     */
    options?: { holderRewardBps: number; antiSnipeSeconds: number },
  ) => Promise<Address>;
  /**
   * A sale pays out in ETH: the swap and the unwrap are one transaction, after an approval. `minOut` is set by the page
   * at the press (lib/chimi/quote.ts), so before that approval: once it is sent anyone can see the sale coming, and a
   * price read after it could already have been moved against it.
   */
  trade: (coin: Coin, side: "buy" | "sell", amount: string, minOut: bigint) => Promise<`0x${string}`>;
  /**
   * Buys with a set amount of ETH in one confirmation, for the buttons on feed cards. The minimum comes from a dry
   * run of this exact swap, so it already allows for the price the buy itself moves, less `slippageBps` (2%).
   */
  quickBuy: (coin: Coin, eth: string, slippageBps?: number) => Promise<`0x${string}`>;
  /** Turns wrapped ETH back into ETH: the whole balance, or just `amount`. */
  unwrap: (amount?: bigint) => Promise<string>;
  /**
   * Sweeps the pool fees of these launch positions, one transaction per locker. Anyone can send it; each
   * creator's share goes to the wallet stamped on the lock. Answers with what this wallet received: as ETH, and as
   * wrapped ETH that is still to be unwrapped.
   */
  claimFees: (positions: LockedPosition[]) => Promise<{ hash: string } & Claimed>;
  /** Sends the creator what has unlocked so far in their first-buy lock `id`. Answers with what was sent. */
  claimLock: (id: bigint, lock?: string) => Promise<{ hash: string; amount: bigint }>;
  /** Pays this wallet its holder rewards from a coin launched with them (ChimiCoin.claimRewards). Answers with what was paid. */
  claimRewards: (token: Address) => Promise<{ hash: string; amount: bigint }>;
  /**
   * Sends `wei` of ETH from Ethereum to the same address on GIWA through GIWA's own bridge (Bridge page). Moves the
   * wallet to Ethereum first, and refuses a wallet that is a smart contract there (the same address on GIWA might not be
   * its owner's). Answers with the deposit's hash as soon as the wallet sends it.
   */
  bridgeToGiwa: (wei: bigint) => Promise<`0x${string}`>;
  /**
   * The Earn page's vault (lib/chimi/earn.ts). A deposit or a withdrawal is a request the next settlement fills; `claim`
   * then takes what was filled. Amounts are in the asset's units for a deposit and in shares for a withdrawal.
   */
  earn: {
    deposit: (part: Tranche, assets: bigint) => Promise<`0x${string}`>;
    withdraw: (part: Tranche, shares: bigint) => Promise<`0x${string}`>;
    claim: (part: Tranche, what: "deposit" | "withdraw") => Promise<`0x${string}`>;
    /** Testnets: free test money for the vault, from its provider's faucet. */
    testMoney: () => Promise<{ hash: `0x${string}`; amount: bigint }>;
  };
  /** Personal-sign with the connected wallet (used to publish token pictures). */
  signMessage: (message: string) => Promise<`0x${string}`>;
  /**
   * Tips the creator of `token` `wei` of ETH with a message (90% to them, 10% to the platform). `onSigned` hears the
   * transaction as soon as the wallet sends it; the promise settles once it's confirmed, with the hash it landed under.
   */
  tip: (token: Address, wei: bigint, message: string, onSigned?: (hash: `0x${string}`) => void) => Promise<`0x${string}`>;
};

const Ctx = createContext<ChimiContext | null>(null);

/** The wallet connected on this site (lib/chimi/wallets.ts), else the browser's default one. */
function ethereum(): EIP1193Provider | undefined {
  return activeProvider();
}

/** Set when the user disconnects, so the next visit doesn't quietly pick the wallet back up. */
const SIGNED_OUT = "chimi.wallet.off";

const moveToGiwa = (eth: EIP1193Provider) =>
  moveToChain(eth, {
    chainId: numberToHex(NETWORK.id),
    chainName: NETWORK.name,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: [NETWORK.rpc],
    ...(NETWORK.explorer.url ? { blockExplorerUrls: [NETWORK.explorer.url] } : {}),
  });


export function ChimiProvider({ children }: { children: ReactNode }) {
  const [deployment, setDeployment] = useState<Deployment | null>(null);
  const [coins, setCoins] = useState<Coin[]>([]);
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState(false);
  const [note, setNote] = useState("");
  const [account, setAccount] = useState<Address | undefined>();
  const walletRef = useRef<WalletClient | undefined>(undefined);
  const accountRef = useRef<Address | undefined>(undefined);
  const loadGen = useRef(0);

  const live = deployment ? isDeployed(deployment) : false;

  const refresh = useCallback(async () => {
    const dep = deployment;
    if (!dep) return;
    if (!isDeployed(dep)) {
      setCoins(previewCoins);
      setPreview(true);
      setNote("Preview coins. The factory is not on this chain yet.");
      return;
    }
    const id = ++loadGen.current;
    const next = await loadCoins(dep);
    if (id !== loadGen.current) return;
    if (next.length === 0) {
      setCoins(previewCoins);
      setPreview(true);
      setNote("Preview coins. Nothing has been launched on the factory yet.");
      return;
    }
    setCoins(next);
    setPreview(false);
    setNote("");
  }, [deployment]);

  useEffect(() => {
    let cancel = false;
    void (async () => {
      try {
        const dep = (await fetch("/deployments.json").then((r) => r.json())) as Deployment;
        if (cancel) return;
        setDeployment(dep);
        if (!isDeployed(dep)) {
          setCoins(previewCoins);
          setPreview(true);
          setNote("Preview coins. The factory is not on this chain yet.");
          return;
        }
        const id = ++loadGen.current;
        const next = await loadCoins(dep);
        if (cancel || id !== loadGen.current) return;
        if (next.length === 0) {
          setCoins(previewCoins);
          setPreview(true);
          setNote("Preview coins. Nothing has been launched on the factory yet.");
          return;
        }
        setCoins(next);
        setPreview(false);
        setNote("");
      } catch (err) {
        if (!cancel) setNote(short(err));
      } finally {
        if (!cancel) setLoading(false);
      }
    })();
    return () => {
      cancel = true;
    };
  }, []);

  const [picker, setPicker] = useState<{ wallets: FoundWallet[]; pick: (wallet: FoundWallet | undefined) => void } | null>(null);
  const unfollow = useRef<(() => void) | undefined>(undefined);

  // Follow the connected wallet when the user switches account in it, or locks it.
  const follow = useCallback((eth: EIP1193Provider) => {
    unfollow.current?.();
    const events = eth as EIP1193Provider & {
      on?: (event: string, fn: (accounts: string[]) => void) => void;
      removeListener?: (event: string, fn: (accounts: string[]) => void) => void;
    };
    const onAccounts = (accounts: string[]) => {
      if (!accountRef.current) return;
      const first = accounts[0];
      if (!first) {
        walletRef.current = undefined;
        accountRef.current = undefined;
        setAccount(undefined);
        return;
      }
      const who = getAddress(first);
      walletRef.current = createWalletClient({ chain: giwaChain, transport: custom(eth) });
      accountRef.current = who;
      setAccount(who);
    };
    events.on?.("accountsChanged", onAccounts);
    unfollow.current = () => events.removeListener?.("accountsChanged", onAccounts);
  }, []);
  useEffect(() => () => unfollow.current?.(), []);

  // The wallet connected last is picked up again on load, without a prompt, if it still trusts this site.
  useEffect(() => {
    let off = false;
    try {
      off = localStorage.getItem(SIGNED_OUT) === "1";
    } catch {
      /* private mode */
    }
    if (off) return;
    const wallet = lastWallet();
    if (!wallet) return;
    let cancel = false;
    void (wallet.provider.request({ method: "eth_accounts" }) as Promise<string[]>)
      .then((accounts) => {
        const first = accounts[0];
        if (cancel || !first) return;
        setActiveWallet(wallet);
        const who = getAddress(first);
        walletRef.current = createWalletClient({ chain: giwaChain, transport: custom(wallet.provider) });
        accountRef.current = who;
        setAccount(who);
        follow(wallet.provider);
      })
      .catch(() => undefined);
    return () => {
      cancel = true;
    };
  }, [follow]);

  /** Which wallet to connect: straight to it when only one is installed, else the user picks from the list. */
  const pickWallet = useCallback(() => {
    const wallets = findWallets();
    if (wallets.length === 0) return Promise.reject(new Error("No wallet in this browser."));
    if (wallets.length === 1) return Promise.resolve(wallets[0]!);
    return new Promise<FoundWallet>((resolve, reject) => {
      setPicker({
        wallets,
        pick: (wallet) => {
          setPicker(null);
          if (wallet) resolve(wallet);
          else reject(new Error("Connection cancelled."));
        },
      });
    });
  }, []);

  const connect = useCallback(async () => {
    const wallet = await pickWallet();
    // The wallet's own account chooser, even when it already trusts this site.
    const accounts = await chooseAccounts(wallet.provider);
    const first = accounts[0];
    if (!first) return;
    const who = getAddress(first);
    const next = createWalletClient({ chain: giwaChain, transport: custom(wallet.provider) });
    setActiveWallet(wallet);
    await moveToGiwa(wallet.provider);
    try {
      localStorage.removeItem(SIGNED_OUT);
    } catch {
      /* private mode */
    }
    walletRef.current = next;
    accountRef.current = who;
    setAccount(who);
    follow(wallet.provider);
    return { who, client: next };
  }, [pickWallet, follow]);

  const disconnect = useCallback(() => {
    const eth = activeProvider();
    // The signed pass that likes comments as this wallet doesn't stay behind in the browser.
    if (accountRef.current) forgetPass(accountRef.current);
    unfollow.current?.();
    unfollow.current = undefined;
    walletRef.current = undefined;
    accountRef.current = undefined;
    setAccount(undefined);
    setActiveWallet(undefined);
    try {
      localStorage.setItem(SIGNED_OUT, "1");
    } catch {
      /* private mode */
    }
    // So the next Connect asks again, in wallets that can forget a site.
    void forgetSite(eth);
  }, []);

  const ensureChain = useCallback(async () => {
    const eth = ethereum();
    const client = walletRef.current;
    if (!eth || !client) return;
    const id = await client.getChainId().catch(() => undefined);
    if (id !== giwaChain.id) await moveToGiwa(eth);
  }, []);

  /** The connected wallet, connecting first if needed. Transactions also make sure it is on GIWA. */
  async function ready(forTransaction = true) {
    if (accountRef.current && walletRef.current) {
      if (forTransaction) await ensureChain();
      return { who: accountRef.current, client: walletRef.current };
    }
    const got = await connect();
    if (!got) throw new Error("Connect a wallet first.");
    return got;
  }

  const createCoin = useCallback(
    async (
      name: string,
      symbol: string,
      firstBuy: string,
      burnOwnCoin = true,
      lock?: { cliff: number; vesting: number },
      holderRewards = true,
      options?: { holderRewardBps: number; antiSnipeSeconds: number },
    ) => {
      if (!deployment || !isDeployed(deployment)) throw new Error("Deploy the factory before launching a coin.");
      const locked = !!lock && lock.cliff + lock.vesting > 0;
      if (locked && !deployment.creatorLock && !deployment.hooks) throw new Error("Locking a first buy isn't available yet.");
      if (locked && !(Number(firstBuy) > 0)) throw new Error("Set a first buy to lock.");
      const { who, client } = await ready();
      if (deployment.hooks) {
        // Hook launches: one function on the launcher takes everything. The coin opens where the first pad's coins do.
        const launcher = deployment.hooks.launcher;
        const [creationFee, startMcapWei] = await Promise.all([
          publicClient.readContract({ address: launcher, abi: hookLauncherAbi, functionName: "creationFee" }),
          hookStartMcap(deployment),
        ]);
        const hash = await client.writeContract({
          account: who,
          chain: giwaChain,
          address: launcher,
          abi: hookLauncherAbi,
          functionName: "create",
          args: [
            {
              name: name.trim(),
              symbol: symbol.trim(),
              metadataURI: "",
              startMcapWei,
              lockCliff: locked ? BigInt(lock!.cliff) : 0n,
              lockVesting: locked ? BigInt(lock!.vesting) : 0n,
              burnOwnCoin,
              holderRewardBps: options ? options.holderRewardBps : holderRewards ? 1_000 : 0,
              antiSnipeSeconds: options?.antiSnipeSeconds ?? 0,
            },
          ],
          value: creationFee + parseEther(firstBuy.trim() || "0"),
        });
        const receipt = await landed(hash, "The launch failed on-chain, so no coin was made. Only gas was spent.");
        const token = parseEventLogs({ abi: hookLauncherAbi, logs: receipt.logs, eventName: "TokenLaunched" })[0]?.args.token;
        if (!token) throw new Error("The launch confirmed, but the new token was not in the receipt.");
        void refresh().catch(() => undefined);
        return token;
      }
      const fee = await publicClient.readContract({
        address: deployment.factory,
        abi: factoryAbi,
        functionName: "creationFeeDue",
        args: [who],
      });
      const value = fee + parseEther(firstBuy.trim() || "0");
      const base = { account: who, chain: giwaChain, address: deployment.factory, abi: factoryAbi, value } as const;
      // With holder rewards on the pad (ChimiPadV4), every launch goes through `launch`/`launchLocked`, which take both boxes.
      const v4 = !!deployment.holderRewards;
      // On ChimiPadV5 one function takes everything: the holders' share the creator picked and the anti-snipe time.
      const v5 = v4 && !!deployment.launchOptions;
      const hash = v5
        ? await client.writeContract({
            ...base,
            functionName: "launchCoin",
            args: [
              {
                name: name.trim(),
                symbol: symbol.trim(),
                burnOwnCoin,
                holderRewardBps: options ? options.holderRewardBps : holderRewards ? 1_000 : 0,
                antiSnipeSeconds: options?.antiSnipeSeconds ?? 0,
                lockCliff: locked ? BigInt(lock!.cliff) : 0n,
                lockVesting: locked ? BigInt(lock!.vesting) : 0n,
              },
            ],
          })
        : v4 && locked
        ? await client.writeContract({ ...base, functionName: "launchLocked", args: [name.trim(), symbol.trim(), burnOwnCoin, holderRewards, BigInt(lock!.cliff), BigInt(lock!.vesting)] })
        : v4
        ? await client.writeContract({ ...base, functionName: "launch", args: [name.trim(), symbol.trim(), burnOwnCoin, holderRewards] })
        : locked
        ? await client.writeContract({ ...base, functionName: "createTokenWithEthLocked", args: [name.trim(), symbol.trim(), burnOwnCoin, BigInt(lock!.cliff), BigInt(lock!.vesting)] })
        : deployment.burner
        ? await client.writeContract({ ...base, functionName: "createTokenWithEth", args: [name.trim(), symbol.trim(), burnOwnCoin] })
        : await client.writeContract({ ...base, functionName: "createTokenMemeInstantQuoteWithEth", args: [name.trim(), symbol.trim()] });
      const receipt = await landed(hash, "The launch failed on-chain, so no coin was made. Only gas was spent.");
      const created = parseEventLogs({
        abi: factoryAbi,
        logs: receipt.logs,
        eventName: "InstantQuoteTokenCreated",
      });
      const token = created[0]?.args.token;
      if (!token) throw new Error("The launch confirmed, but the new token was not in the receipt.");
      // The coin exists now, whatever happens to this read: the board catches up on its own.
      void refresh().catch(() => undefined);
      return token;
    },
    [deployment, refresh],
  );

  const trade = useCallback(
    async (coin: Coin, side: "buy" | "sell", amount: string, minOut: bigint) => {
      if (coin.preview) throw new Error("Preview coin. Launch a real one to trade.");
      if (!deployment) throw new Error("Factory not loaded.");
      const { who, client } = await ready();
      const qty = parseEther(amount.trim());
      if (isHookCoin(coin)) {
        // A hook coin trades through Chimi's own router: ETH in or ETH out in one call, and it lapses after 20 minutes.
        if (!deployment.hooks) throw new Error("Hook launches aren't on this deployment.");
        const hookRouter = deployment.hooks.router;
        const until = BigInt(Math.floor(Date.now() / 1000) + 1200);
        const base = { account: who, chain: giwaChain, address: hookRouter, abi: hookRouterAbi } as const;
        if (side === "buy") {
          const hash = await client.writeContract({ ...base, functionName: "buyExactIn", args: [coin.token, minOut, who, until], value: qty }).catch((err: unknown) => {
            throw hitWalletLimit(err, WALLET_LIMIT_SELECTOR) ? new Error(WALLET_LIMIT_NOTE) : err;
          });
          const bought = await landed(hash, "The buy failed on-chain, so nothing was bought. If the price moved past your minimum, try a smaller amount or more slippage.");
          void refresh().catch(() => undefined);
          return bought.transactionHash;
        }
        await approveExactly({ client, who, token: coin.token, spender: hookRouter, amount: qty, then: "nothing was sold" });
        const hash = await client.writeContract({ ...base, functionName: "sellExactIn", args: [coin.token, qty, minOut, who, until] });
        const sold = await landed(hash, "The sale failed on-chain, so nothing was sold. If the price moved past your minimum, try a smaller amount or more slippage.");
        void refresh().catch(() => undefined);
        return sold.transactionHash;
      }
      // Each coin trades on the DEX that made its pool, at that pool's fee.
      const router = dexOf(deployment, coin).swapRouter;
      const fee = coin.fee ?? POOL_FEE;
      if (side === "buy") {
        const hash = await client.writeContract({
          account: who,
          chain: giwaChain,
          address: router,
          abi: routerAbi,
          functionName: "exactInputSingle",
          args: [
            {
              tokenIn: deployment.weth,
              tokenOut: coin.token,
              fee,
              recipient: who,
              amountIn: qty,
              amountOutMinimum: minOut,
              sqrtPriceLimitX96: 0n,
            },
          ],
          value: qty,
        });
        // A swap that lands but reverts spends only gas. The usual cause is a fill below the minimum received.
        const bought = await landed(hash, "The buy failed on-chain, so nothing was bought. If the price moved past your minimum, try a smaller amount or more slippage.");
        // Done. The board is read again on its own, so a node that won't answer now can't make this look like a failure.
        void refresh().catch(() => undefined);
        return bought.transactionHash;
      }
      await approveExactly({ client, who, token: coin.token, spender: router, amount: qty, then: "nothing was sold" });
      // One transaction: the pool pays its wrapped ETH to the router, which unwraps it and sends ETH on.
      // Either both happen or neither, and the sale lapses if it hasn't landed in 20 minutes.
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200);
      const hash = await client.writeContract({
        account: who,
        chain: giwaChain,
        address: router,
        abi: routerAbi,
        functionName: "multicall",
        args: [
          deadline,
          [
            encodeFunctionData({
              abi: routerAbi,
              functionName: "exactInputSingle",
              args: [
                {
                  tokenIn: coin.token,
                  tokenOut: deployment.weth,
                  fee,
                  recipient: ROUTER_KEEPS,
                  amountIn: qty,
                  amountOutMinimum: minOut,
                  sqrtPriceLimitX96: 0n,
                },
              ],
            }),
            encodeFunctionData({ abi: routerAbi, functionName: "unwrapWETH9", args: [minOut, who] }),
          ],
        ],
      });
      const sold = await landed(hash, "The sale failed on-chain, so nothing was sold. If the price moved past your minimum, try a smaller amount or more slippage.");
      void refresh().catch(() => undefined);
      return sold.transactionHash;
    },
    [deployment, refresh],
  );

  const quickBuy = useCallback(
    async (coin: Coin, eth: string, slippageBps = 200) => {
      if (coin.preview) throw new Error("Preview coin. Launch a real one to trade.");
      if (!deployment) throw new Error("Factory not loaded.");
      const { who } = await ready();
      const qty = parseEther(eth);
      // A buy can't spend more than the wallet holds: say so plainly, with what it does hold, before pricing anything.
      const held = await publicClient.getBalance({ address: who }).catch(() => undefined);
      if (held !== undefined && held < qty) throw new Error(`Not enough ETH for a ${eth} ETH buy. You have ${ethText(Number(formatEther(held)))} ETH.`);
      // A one-tap buy shows no panel, so it isn't made while the coin's anti-snipe would burn part of it.
      const guard = await readAntiSnipe(coin.token, hookGuard(deployment, coin)).catch(() => null);
      const fall = guard ? antiSnipeNow(guard) : null;
      if (fall?.on) {
        throw new Error(
          guard?.hook
            ? `Anti-snipe is on for ${coin.symbol} for another ${clockText(fall.left)}: ${cutLabel(fall.keptBps)} of a buy now would go to its holders as a fee. Wait, or open the coin to buy anyway.`
            : `Anti-snipe is on for ${coin.symbol} for another ${clockText(fall.left)}: a buy now would keep only ${keptLabel(fall.keptBps)} of its coins. Wait, or open the coin to buy anyway.`,
        );
      }
      let expected: bigint;
      try {
        if (isHookCoin(coin)) {
          if (!deployment.hooks) throw new Error("Hook launches aren't on this deployment.");
          const run = await publicClient.simulateContract({ account: who, address: deployment.hooks.router, abi: hookRouterAbi, functionName: "buyExactIn", args: [coin.token, 0n, who, BigInt(Math.floor(Date.now() / 1000) + 1200)], value: qty });
          expected = run.result;
        } else {
          const router = dexOf(deployment, coin).swapRouter;
          const fee = coin.fee ?? POOL_FEE;
          const run = await publicClient.simulateContract({
            account: who,
            address: router,
            abi: routerAbi,
            functionName: "exactInputSingle",
            args: [{ tokenIn: deployment.weth, tokenOut: coin.token, fee, recipient: who, amountIn: qty, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }],
            value: qty,
          });
          expected = run.result;
        }
      } catch (err) {
        if (hitWalletLimit(err, WALLET_LIMIT_SELECTOR)) throw new Error(WALLET_LIMIT_NOTE);
        // viem sums a node's refusal up generically ("Transaction creation failed.") and keeps the node's own words
        // ("EVM error: OutOfFunds" on GIWA) in `details`, so both are read.
        const details = err && typeof err === "object" && "details" in err ? String((err as { details: unknown }).details) : "";
        throw new Error(/insufficient|exceeds|balance|funds/i.test(`${short(err)} ${details}`) ? `Not enough ETH for a ${eth} ETH buy.` : "Couldn’t price that buy. Try again in a moment.");
      }
      return trade(coin, "buy", eth, (expected * BigInt(10_000 - slippageBps)) / 10_000n);
    },
    [deployment, trade],
  );

  const unwrap = useCallback(
    async (amount?: bigint) => {
      if (!deployment) throw new Error("Factory not loaded.");
      const { who, client } = await ready();
      const bal = await publicClient.readContract({
        address: deployment.weth,
        abi: wethAbi,
        functionName: "balanceOf",
        args: [who],
      });
      const wad = amount !== undefined && amount < bal ? amount : bal;
      if (wad === 0n) throw new Error("No wrapped ETH to unwrap.");
      const hash = await client.writeContract({
        account: who,
        chain: giwaChain,
        address: deployment.weth,
        abi: wethAbi,
        functionName: "withdraw",
        args: [wad],
      });
      const done = await landed(hash, "The unwrap failed on-chain, so your wrapped ETH is still in your wallet.");
      return done.transactionHash;
    },
    [deployment],
  );

  const claimFees = useCallback(
    async (positions: LockedPosition[]) => {
      if (!deployment) throw new Error("Factory not loaded.");
      if (positions.length === 0) throw new Error("Nothing to claim.");
      const { who, client } = await ready();
      // Position ids repeat across DEXes, so each locker gets its own sweep.
      const byLocker = new Map<Address, bigint[]>();
      for (const p of positions) if (!p.hook) byLocker.set(p.locker, [...(byLocker.get(p.locker) ?? []), p.positionId]);
      let last: `0x${string}` | undefined;
      let eth = 0n;
      let wrapped = 0n;
      // Hook coins: one claim at the hook per coin (it sweeps the pool's fee in first), all in one confirmation.
      const hookCoins = positions.flatMap((p) => (p.hook ? [p.hook] : []));
      if (hookCoins.length > 0) {
        const hooks = deployment.hooks;
        if (!hooks) throw new Error("Hook launches aren't on this deployment.");
        const calls = hookCoins.map((c) => ({ target: hooks.hook, allowFailure: true, callData: encodeFunctionData({ abi: hookAbi, functionName: "claimCreatorFees", args: [hookPoolKey(deployment, c)] }) }));
        const hash =
          calls.length === 1
            ? await client.writeContract({ account: who, chain: giwaChain, address: hooks.hook, abi: hookAbi, functionName: "claimCreatorFees", args: [hookPoolKey(deployment, hookCoins[0]!)] })
            : await client.writeContract({ account: who, chain: giwaChain, address: NETWORK.multicall3, abi: multicall3Abi, functionName: "aggregate3", args: [calls] });
        const receipt = await landed(hash, "The claim didn’t go through.");
        last = receipt.transactionHash;
        // The hook pays ETH itself; wrapped ETH comes out of the pool manager (or the hook, if an ETH payment bounced).
        const got = claimedBy(receipt.logs, who, deployment.weth, [hooks.hook, hooks.poolManager]);
        eth += got.eth;
        wrapped += got.wrapped;
      }
      for (const [locker, ids] of byLocker) {
        const hash =
          ids.length === 1
            ? await client.writeContract({ account: who, chain: giwaChain, address: locker, abi: lockerAbi, functionName: "collectFees", args: [ids[0]!] })
            : await client.writeContract({ account: who, chain: giwaChain, address: locker, abi: lockerAbi, functionName: "collectFeesBatch", args: [ids] });
        const receipt = await landed(hash, "The claim didn’t go through.");
        last = receipt.transactionHash;
        // What came in is in the receipt itself, so nothing has to be read after the claim has gone through.
        const got = claimedBy(receipt.logs, who, deployment.weth, [locker]);
        eth += got.eth;
        wrapped += got.wrapped;
      }
      return { hash: last!, eth, wrapped };
    },
    [deployment],
  );

  const tip = useCallback(
    async (token: Address, wei: bigint, message: string, onSigned?: (hash: `0x${string}`) => void) => {
      const tips = deployment?.tips?.address;
      if (!tips) throw new Error("Tips aren’t switched on yet.");
      const { who, client } = await ready();
      const hash = await client.writeContract({ account: who, chain: giwaChain, address: tips, abi: tipsAbi, functionName: "tip", args: [token, message], value: wei });
      onSigned?.(hash);
      const receipt = await landed(hash, "The tip failed on-chain, so no ETH left your wallet but gas.");
      return receipt.transactionHash;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [deployment],
  );

  const claimLock = useCallback(
    async (id: bigint, lock?: string) => {
      // Only this deployment's own lock contracts: the first pad's, or the hook launcher's.
      const lockAddress = [deployment?.creatorLock?.address, deployment?.hooks?.firstBuyLock].find((a) => !!a && (!lock || a.toLowerCase() === lock.toLowerCase()));
      if (!lockAddress) throw new Error("There's no creator lock on this deployment.");
      const { who, client } = await ready();
      const hash = await client.writeContract({ account: who, chain: giwaChain, address: lockAddress, abi: creatorLockAbi, functionName: "claim", args: [id] });
      const receipt = await landed(hash, "The claim failed on-chain, so nothing moved.");
      const claimed = parseEventLogs({ abi: creatorLockAbi, logs: receipt.logs, eventName: "Claimed" });
      return { hash: receipt.transactionHash, amount: claimed[0]?.args.amount ?? 0n };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [deployment],
  );

  const claimRewards = useCallback(async (token: Address) => {
    const { who, client } = await ready();
    const hash = await client.writeContract({ account: who, chain: giwaChain, address: token, abi: chimiCoinAbi, functionName: "claimRewards", args: [who] });
    const receipt = await landed(hash, "The claim failed on-chain, so nothing moved.");
    const paid = parseEventLogs({ abi: chimiCoinAbi, logs: receipt.logs, eventName: "RewardsClaimed" });
    return { hash: receipt.transactionHash, amount: paid[0]?.args.amount ?? 0n };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const bridgeToGiwa = useCallback(async (wei: bigint) => {
    const l1 = NETWORK.l1;
    if (!l1 || !l1Chain || !l1Client) throw new Error("Bridging isn't set up on this network.");
    if (wei <= 0n) throw new Error("Enter an amount above 0.");
    const { who } = await ready(false);
    const node = l1Client;
    await checkOwnerOnGiwa(() => node.getCode({ address: who }), l1.name);
    const eth = ethereum();
    if (!eth) throw new Error("No wallet in this browser.");
    const client = createWalletClient({ chain: l1Chain, transport: custom(eth) });
    if ((await client.getChainId().catch(() => undefined)) !== l1.id) {
      await moveToChain(eth, {
        chainId: numberToHex(l1.id),
        chainName: l1.name,
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: [l1.rpc],
        blockExplorerUrls: [l1.explorer.url],
      });
    }
    // To the sender's own address on GIWA. bridgeETHTo, not depositETH: the latter refuses EIP-7702 accounts.
    return client.writeContract({
      account: who,
      chain: l1Chain,
      address: l1.standardBridge,
      abi: bridgeAbi,
      functionName: "bridgeETHTo",
      args: [who, DEPOSIT_L2_GAS, CHIMI_TAG],
      value: wei,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const earn = useMemo(
    () => ({
      deposit: async (part: Tranche, assets: bigint) => requestDeposit(await ready(), part, assets),
      withdraw: async (part: Tranche, shares: bigint) => requestWithdraw(await ready(), part, shares),
      claim: async (part: Tranche, what: "deposit" | "withdraw") => claimSettled(await ready(), part, what),
      testMoney: async () => claimTestMoney(await ready()),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const signMessage = useCallback(async (message: string) => {
    const { who, client } = await ready(false);
    return client.signMessage({ account: who, message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = useMemo(
    () => ({
      deployment,
      live,
      coins,
      loading,
      preview,
      note,
      account,
      connect,
      disconnect,
      ensureChain,
      refresh,
      createCoin,
      claimLock,
      claimRewards,
      trade,
      quickBuy,
      unwrap,
      claimFees,
      bridgeToGiwa,
      earn,
      signMessage,
      tip,
    }),
    [deployment, live, coins, loading, preview, note, account, connect, disconnect, ensureChain, refresh, createCoin, claimLock, claimRewards, trade, quickBuy, unwrap, claimFees, bridgeToGiwa, earn, signMessage, tip],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      {picker ? <WalletPicker wallets={picker.wallets} onPick={picker.pick} /> : null}
    </Ctx.Provider>
  );
}

export function useChimi() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useChimi outside provider");
  return ctx;
}
