/**
 * The keeper for the fee burns (contracts/src/ChimiBurner.sol) and the flywheel before them
 * (contracts/src/ChimiFlywheel.sol), run by Vercel Cron ten minutes past every hour through /api/keeper/flywheel. The
 * burns (2, 2b) go a little at a time, on every run. The rest happens once a KST day, on the first run at 00:10; a step
 * that fails is tried again on the next run. In order, each step on its own so one failing doesn't stop the next:
 *
 * 1. Sweep the fees of every coin. Each lock pays the wallets written on it: on the 2% DEX the creator, the
 *    platform, the CHIMI burn (ETH) and, for a coin that burns itself, its own burner (WETH); on the first DEX, the
 *    creator's 70% and the platform's 30%. The creator and the platform get ETH when their wallet is a plain one and
 *    the lockers have `ethPayouts`, and WETH otherwise.
 * 1b. For every coin with holder rewards (contracts/src/ChimiHolderRewards.sol), pass on what its CoinRewards got from
 *    the sweep: the holders' part into the coin as ETH (they claim it on the coin's page), and, for a coin that also
 *    burns itself, the burn's part to its burner, which step 2b then spends. Fullest first, at most MAX_SHARES a run; what
 *    is left over, or failed, is tried again on the next.
 * 1c. Hook coins (../hooks, launched on Uniswap v4 through Chimi's hook): for every coin with something to move, one
 *    claim at the hook, which sweeps the pool's fee in and pays the creator, and one payout of its holders' share into
 *    the coin. Then the hook's flywheel money goes to the burner (step 2 spends it) and the platform's share is paid.
 * 2. Buy back and burn CHIMI with the flywheel's burn half, then with what the burner holds for CHIMI. Every buy is
 *    held to the same terms (lib/chimi/flywheel-rules.ts): it waits when the price is more than 2% above its average
 *    over the last LOG_SPAN blocks, a run spends at most a 200th of a pool's ETH side, a KST day at most 0.25 ETH on
 *    one coin, and it takes no less than 98% of a dry run's price taken just before. What isn't spent waits for the next
 *    run.
 * 2b. For every coin that burns itself, buy the coin with what its burner holds and burn it, on the same terms, at most
 *    MAX_COIN_BURNS coins a run. They take turns: the coin that has waited longest since its last burn goes first.
 *    Hook coins that burn themselves come after, the same way: the hook holds their burn money and only lets the keeper
 *    (or the coin's creator) spend it.
 * 3. Pay the KST day that just ended: the flywheel's holder half, shared by average CHIMI balance over the day among
 *    wallets that averaged at least 10,000 (lib/chimi/flywheel-rules.ts). The plan is saved before anything is sent,
 *    so a run that stops halfway finishes the same plan next time; the contract pays each (day, batch) once.
 *
 * KEEPER_PRIVATE_KEY is the flywheel's keeper wallet (it only needs gas). A dry run reads and plans but sends nothing.
 */
import { createPublicClient, createWalletClient, decodeFunctionResult, encodeFunctionData, http, multicall3Abi, parseAbi, parseAbiItem, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import deploymentJson from "../../public/deployments.json";
import {
  burnerAbi,
  coinBurnerAbi,
  coinRewardsAbi,
  dexesOf,
  erc20Abi,
  factoryAbi,
  flywheelAbi,
  giwaChain,
  holderRewardsAbi,
  hookAbi,
  hookLauncherAbi,
  hookLockerAbi,
  hookPoolKey,
  lockerAbi,
  poolAbi,
  type Deployment,
} from "@/lib/chimi/chain";
import {
  BATCH,
  DAY_LIMIT,
  MIN_BURN,
  MIN_HOLD,
  addSpent,
  averageBalances,
  averageCoinsPerEth,
  batches,
  burnOrder,
  coinsPerEth,
  dryRunAgrees,
  eligible,
  ethDepth,
  isContractCode,
  periodBounds,
  periodDate,
  periodOf,
  planBurn,
  shareOut,
  spentOn,
  stillToDo,
  DAILY,
  type ChimiTransfer,
  type DayDone,
  type SpentDay,
} from "@/lib/chimi/flywheel-rules";
import { env } from "@/server/env";
import { swapEvent } from "@/server/points";
import { WRITE_TRIES, docStore, takeLock, writePause } from "@/server/store";

const deployment = deploymentJson as Deployment;
const DEAD = "0x000000000000000000000000000000000000dead";
const ZERO = "0x0000000000000000000000000000000000000000";
/** Coins bought back and burned per run, so the run stays inside the function's time limit. */
const MAX_COIN_BURNS = 15;
/**
 * No coin is started on later than this into a run, so there is time left to finish and to save what it did. Sharing
 * stops sooner, since the CHIMI burns and the payout come after it.
 */
const LAST_SHARE_MS = 20_000;
const LAST_BURN_MS = 35_000;
/** Below this a coin's holder rewards wait for another day (a share costs the keeper gas). */
const MIN_SHARE = 10n ** 12n;
/** Coins whose holder rewards are shared per run. */
const MAX_SHARES = 25;
/** The public RPC answers getLogs for at most ~10k blocks at a time: about two and a half hours. */
const LOG_SPAN = 9_000n;
const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const ownerAbi = [{ type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }] as const;
const liquidityAbi = parseAbi(["function liquidity() view returns (uint128)"]);
const chimiPoolAbi = parseAbi([
  "function CHIMI_ROUTER() view returns (address)",
  "function CHIMI_POOL_FEE() view returns (uint24)",
  "function factory() view returns (address)",
  "function getPool(address a, address b, uint24 fee) view returns (address)",
]);

type Plan = { period: number; total: string; payouts: [string, string][]; at: number };
type Book = {
  plans: Record<string, Plan>;
  lastRun?: FlywheelReport;
  /** The day's work done so far. */
  daily?: DayDone;
  /** When each coin that burns itself last did (lowercase address → ms). */
  turns?: Record<string, number>;
};

export type FlywheelReport = {
  at: number;
  dry: boolean;
  /** Why the run did nothing at all, when it didn't. */
  skipped?: string;
  keeper?: string;
  keeperEth?: string;
  sweep?: { positions: number; tx: string[] };
  burn?: { ethIn: string; chimiOut: string; tx?: string } | { skipped: string };
  /** The CHIMI burn every coin launched since the fee choice pays (the burner). */
  chimiBurn?: { ethIn: string; chimiOut: string; tx?: string } | { skipped: string };
  /** The KST day (periodOf) whose limit for CHIMI is spent: it isn't bought again before the next one. */
  chimiDone?: number;
  /** Coins that burn themselves, bought back with their own burners. */
  coinBurns?: ({ coin: string; ethIn: string; out: string; tx?: string } | { coin: string; skipped: string })[];
  /** Coins with holder rewards: what went to their holders (ETH) and to their burner (WETH). */
  shares?: { coin: string; toHolders: string; toBurner: string; tx?: string }[];
  /** Hook coins: how many there are, how many had fees to move, and what went to the burner and the platform. */
  hooks?: { coins: number; paid: number; toFlywheel: string; toPlatform: string; tx: string[] };
  payout?: { period: number; date: string; total: string; wallets: number; tx: string[] } | { skipped: string };
  errors: string[];
};

const book = () => docStore<Book>("chimi-flywheel-v1");
/** What the KST day's burns have spent on each coin. */
const spentBook = () => docStore<SpentDay>("chimi-flywheel-spent-v1");

/** A transaction that certainly spent nothing: it was never sent, or it reverted. */
class NothingSpent extends Error {}

function client(): PublicClient {
  return createPublicClient({ chain: giwaChain, transport: http(env("GIWA_RPC") || undefined, { batch: true }) }) as PublicClient;
}

/** The run's last report, for the app's rewards panel. */
export async function lastFlywheelRun(): Promise<FlywheelReport | null> {
  return (await book().load()).doc?.lastRun ?? null;
}

export async function runFlywheel(opts: { dry?: boolean; nowMs?: number } = {}): Promise<FlywheelReport> {
  const started = Date.now();
  const dry = !!opts.dry;
  const report: FlywheelReport = { at: opts.nowMs ?? Date.now(), dry, errors: [] };
  // A deployment since the fee choice may have only the burner (mainnet: holder payouts ended before it launched).
  const fw = deployment.flywheel;
  const burner = deployment.burner;
  if (!fw && !burner && !deployment.hooks) {
    report.skipped = "no flywheel or burner in deployments.json yet";
    return report;
  }
  const release = await takeLock("chimi:flywheel:run", 5 * 60_000);
  if (!release) {
    report.errors.push("another run is going");
    return report;
  }
  const today = periodOf(Math.floor(report.at / 1000));
  const later = (ms: number) => () => Date.now() - started > ms;
  // A dry run plans the whole day's work, also when it has been done.
  let left = stillToDo(undefined, today);
  try {
    const before = (await book().load()).doc;
    if (!dry) left = stillToDo(before?.daily, today);
    const pub = client();
    const key = env("KEEPER_PRIVATE_KEY") as Hex | undefined;
    const account = key ? privateKeyToAccount(key) : undefined;
    if (!dry && !account) throw new Error("KEEPER_PRIVATE_KEY is not set");
    const keeper =
      account?.address ??
      ((fw
        ? await pub.readContract({ address: fw.address, abi: flywheelAbi, functionName: "keeper" })
        : burner
          ? await pub.readContract({ address: burner.address, abi: burnerAbi, functionName: "keeper" })
          : await pub.readContract({ address: deployment.hooks!.hook, abi: hookAbi, functionName: "keeper" })) as Address);
    report.keeper = keeper;
    report.keeperEth = (await pub.getBalance({ address: keeper })).toString();
    const wallet = account ? createWalletClient({ account, chain: giwaChain, transport: http(env("GIWA_RPC") || undefined) }) : undefined;
    const send = async (req: Parameters<PublicClient["simulateContract"]>[0]) => {
      const { request } = await pub.simulateContract({ ...req, account: account ?? keeper } as Parameters<PublicClient["simulateContract"]>[0]).catch((e) => {
        throw new NothingSpent(message(e));
      });
      if (dry || !wallet) return undefined;
      const hash = await wallet.writeContract(request as Parameters<typeof wallet.writeContract>[0]);
      const receipt = await pub.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new NothingSpent(`transaction ${hash} reverted`);
      return hash;
    };

    // 1. Sweep the new coins' fees.
    if (left.has("sweep")) {
      try {
        report.sweep = await sweep(pub, send);
        left.delete("sweep");
      } catch (e) {
        report.errors.push(`sweep: ${message(e)}`);
      }
    }

    // 1b. Pass each coin's holder rewards on (and the burn's part of them, before step 2b spends it).
    if (deployment.holderRewards && left.has("shares")) {
      try {
        const { done, all } = await shares(pub, send, deployment.holderRewards.address, account?.address ?? keeper, later(LAST_SHARE_MS), report.errors);
        report.shares = done;
        // While the sweep still has to be tried again, so does this: the day's fees come with it.
        if (all && !left.has("sweep")) left.delete("shares");
      } catch (e) {
        report.errors.push(`holder rewards: ${message(e)}`);
      }
    }

    // 1c. Hook coins: sweep, pay creators and holders, and send the burner and the platform their shares.
    if (deployment.hooks && left.has("hooks")) {
      try {
        const { all, ...done } = await hookFees(pub, send, account?.address ?? keeper, later(LAST_SHARE_MS), report.errors);
        report.hooks = done;
        if (all) left.delete("hooks");
      } catch (e) {
        report.errors.push(`hook coins: ${message(e)}`);
      }
    }

    // 2. Buy back and burn CHIMI with the flywheel's burn half. Its pool's average price is read once for both burns.
    let purse: Promise<Purse> | undefined;
    let chimiMarkets: Promise<Map<string, Market>> | undefined;
    const run: Run = { pub, send, from: account?.address ?? keeper, purse: () => (purse ??= openPurse(today, dry)), late: later(LAST_BURN_MS) };
    const chimiMarket = async (chimi: Address) => (await (chimiMarkets ??= markets(pub, [chimi]))).get(chimi.toLowerCase())!;
    if (fw) {
      try {
        const [toBurn] = (await pub.readContract({ address: fw.address, abi: flywheelAbi, functionName: "pending" })) as readonly [bigint, bigint];
        if (toBurn < MIN_BURN) report.burn = { skipped: `burn half ${toBurn} wei is under the minimum` };
        else {
          const bought = await buyAndBurn(run, await chimiMarket(fw.chimi), toBurn, (amountIn, minOut) => ({
            address: fw.address,
            abi: flywheelAbi,
            functionName: "buybackAndBurn",
            args: [amountIn, minOut],
          }));
          report.burn = "skipped" in bought ? bought : { ethIn: bought.ethIn, chimiOut: bought.out, tx: bought.tx };
        }
      } catch (e) {
        report.errors.push(`burn: ${message(e)}`);
      }
    }

    // 2. (continued) The burner: CHIMI, then each coin that burns itself.
    if (burner) {
      try {
        const waiting = (await pub.readContract({ address: burner.address, abi: burnerAbi, functionName: "pendingChimi" })) as bigint;
        if (waiting < MIN_BURN) report.chimiBurn = { skipped: `${waiting} wei waiting is under the minimum` };
        else {
          const bought = await buyAndBurn(run, await chimiMarket(burner.chimi), waiting, (amountIn, minOut) => ({
            address: burner.address,
            abi: burnerAbi,
            functionName: "burnChimi",
            args: [amountIn, minOut],
          }));
          report.chimiBurn = "skipped" in bought ? bought : { ethIn: bought.ethIn, chimiOut: bought.out, tx: bought.tx };
        }
        if (DAY_LIMIT - (await run.purse()).today(burner.chimi) < MIN_BURN) report.chimiDone = today;
      } catch (e) {
        report.errors.push(`CHIMI burn: ${message(e)}`);
      }
      try {
        report.coinBurns = await coinBurns(run, burner.address, before?.turns ?? {}, report.errors);
      } catch (e) {
        report.errors.push(`coin burns: ${message(e)}`);
      }
    }

    // 2b. (continued) Hook coins that burn themselves, with what is left of the run's turns.
    if (deployment.hooks) {
      try {
        const done = (report.coinBurns ?? []).filter((b) => !("skipped" in b)).length;
        report.coinBurns = [...(report.coinBurns ?? []), ...(await hookBurns(run, before?.turns ?? {}, MAX_COIN_BURNS - done, report.errors))];
      } catch (e) {
        report.errors.push(`hook coin burns: ${message(e)}`);
      }
    }

    // 3. Pay the day that just ended, by the chain's clock. Only the flywheel pays holders.
    if (fw && left.has("payout")) {
      try {
        const head = await pub.getBlock();
        report.payout = await payout(pub, send, Number(head.timestamp), dry);
        left.delete("payout");
      } catch (e) {
        report.errors.push(`payout: ${message(e)}`);
      }
    }
  } catch (e) {
    report.errors.push(message(e));
  } finally {
    if (!dry) await saveReport(report, { day: today, done: DAILY.filter((step) => !left.has(step)) }).catch(() => undefined);
    await release();
  }
  return report;
}

type Call = Parameters<PublicClient["simulateContract"]>[0];
type Send = (req: Call) => Promise<string | undefined>;
/** What every buy of a run shares: the node, the sender, and the count of what was spent. */
type Run = {
  pub: PublicClient;
  send: Send;
  from: Address;
  purse: () => Promise<Purse>;
  /** True once it is too late into the run to start on another coin. */
  late: () => boolean;
};

type Purse = {
  /** ETH spent on a coin by this run, and by every run this KST day. */
  thisRun: (coin: string) => bigint;
  today: (coin: string) => bigint;
  /** Counts ETH as spent, or as not spent after all when it's negative. Throws when it can't be counted. */
  count: (coin: string, wei: bigint) => Promise<void>;
};

/** The day's count of ETH spent on each coin, kept in Redis so a second run the same day goes on from it. A dry run only reads it. */
async function openPurse(day: number, dry: boolean): Promise<Purse> {
  const store = spentBook();
  let doc = (await store.load()).doc;
  const run = new Map<string, bigint>();
  const save = async (coin: string, wei: bigint) => {
    if (dry) return addSpent(doc, day, coin, wei);
    for (let attempt = 0; store.writable && attempt < WRITE_TRIES; attempt++) {
      await writePause(attempt);
      const loaded = await store.load();
      const next = addSpent(loaded.doc, day, coin, wei);
      if (await store.save(next, loaded.rev)) return next;
    }
    throw new Error("the day's spending can't be counted, so nothing is bought");
  };
  return {
    thisRun: (coin) => run.get(coin.toLowerCase()) ?? 0n,
    today: (coin) => spentOn(doc, day, coin),
    count: async (coin, wei) => {
      doc = await save(coin, wei);
      run.set(coin.toLowerCase(), (run.get(coin.toLowerCase()) ?? 0n) + wei);
    },
  };
}

/** A coin's pool, and how many of the coin one ETH bought there on average lately. */
type Market = {
  coin: Address;
  pool: Address;
  fee: number;
  wethIs0: boolean;
  locked: bigint;
  average: bigint;
  /** For a hook coin, which has no pool contract to ask: its price and liquidity right now. */
  state?: () => Promise<readonly [bigint, bigint]>;
};

/** The pools of these coins (lowercase address → pool), each with its average price over the last LOG_SPAN blocks. */
async function markets(pub: PublicClient, coins: Address[]): Promise<Map<string, Market>> {
  if (coins.length === 0) return new Map();
  const launches = (await pub.multicall({
    allowFailure: false,
    contracts: coins.map((c) => ({ address: deployment.factory, abi: factoryAbi, functionName: "getPool", args: [c] }) as const),
  })) as { uniPool: Address; liquidity: bigint }[];
  const pools = await Promise.all(launches.map((l) => (l.uniPool === ZERO ? burnersPool(pub) : l.uniPool)));
  // The prices are read before the logs: a swap that slips in between is then in the logs, not taken for the usual price.
  const reads = await pub.multicall({
    allowFailure: false,
    contracts: pools.flatMap((address) => [
      { address, abi: poolAbi, functionName: "token0" } as const,
      { address, abi: poolAbi, functionName: "fee" } as const,
      { address, abi: poolAbi, functionName: "slot0" } as const,
    ]),
  });
  const { number: to } = await pub.getBlock();
  const from = to > LOG_SPAN ? to - LOG_SPAN : 0n;
  const logs = await pub.getLogs({ address: pools, event: swapEvent, fromBlock: from + 1n, toBlock: to, strict: true });
  return new Map(
    coins.map((coin, i) => {
      const pool = pools[i]!;
      const wethIs0 = (reads[i * 3] as Address).toLowerCase() === deployment.weth.toLowerCase();
      const locked = launches[i]!.liquidity;
      const swaps = logs
        .filter((l) => l.address.toLowerCase() === pool.toLowerCase())
        .map((l) => ({ block: l.blockNumber, index: l.logIndex, amount0: l.args.amount0, amount1: l.args.amount1, sqrtPriceX96: l.args.sqrtPriceX96, liquidity: l.args.liquidity }));
      const now = (reads[i * 3 + 2] as readonly [bigint, ...unknown[]])[0];
      const average = averageCoinsPerEth(swaps, { from, to, now, wethIs0, locked });
      return [coin.toLowerCase(), { coin, pool, fee: Number(reads[i * 3 + 1]), wethIs0, locked, average }];
    }),
  );
}

/** The pool the burner buys CHIMI in, for a CHIMI that wasn't launched on this pad (docs/MAINNET.md allows one). */
async function burnersPool(pub: PublicClient): Promise<Address> {
  const { address, chimi } = deployment.burner!;
  const [router, fee] = await Promise.all([
    pub.readContract({ address, abi: chimiPoolAbi, functionName: "CHIMI_ROUTER" }),
    pub.readContract({ address, abi: chimiPoolAbi, functionName: "CHIMI_POOL_FEE" }),
  ]);
  const factory = await pub.readContract({ address: router, abi: chimiPoolAbi, functionName: "factory" });
  return pub.readContract({ address: factory, abi: chimiPoolAbi, functionName: "getPool", args: [deployment.weth, chimi, fee] });
}

/**
 * One burn: checks the pool's price against its average, works out how much may be spent, takes a dry run, counts the
 * spending and then sends the buy. `request` is the contract call that buys with `amountIn` and burns what it gets.
 */
async function buyAndBurn(run: Run, market: Market, waiting: bigint, request: (amountIn: bigint, minOut: bigint) => Call): Promise<{ ethIn: string; out: string; tx?: string } | { skipped: string }> {
  const { coin, pool, fee, wethIs0, locked, average } = market;
  const purse = await run.purse();
  const [sqrtPrice, active] = market.state
    ? await market.state()
    : await run.pub
        .multicall({
          allowFailure: false,
          contracts: [
            { address: pool, abi: poolAbi, functionName: "slot0" },
            { address: pool, abi: liquidityAbi, functionName: "liquidity" },
          ],
        })
        .then(([slot0, liquidity]) => [slot0[0], liquidity] as const);
  const now = coinsPerEth(sqrtPrice, wethIs0);
  // Only the launch liquidity counts toward the depth: it can't leave, while other liquidity may be there for a moment.
  const liquidity = locked > 0n && locked < active ? locked : active;
  const plan = planBurn({ waiting, now, average, depth: ethDepth(sqrtPrice, liquidity, wethIs0), thisRun: purse.thisRun(coin), today: purse.today(coin) });
  if ("skipped" in plan) return plan;
  const { amountIn } = plan;

  const { result } = await run.pub.simulateContract({ ...request(amountIn, 0n), account: run.from } as Call);
  // burnCoin answers [spent, out]; the CHIMI burns answer what they got.
  const out = (Array.isArray(result) ? result[1] : result) as bigint;
  if (!dryRunAgrees(amountIn, out, now, fee)) return { skipped: "a dry run gets less than the pool's price promises" };

  // Counted before it is sent, so a run cut short can't spend the same allowance twice.
  await purse.count(coin, amountIn);
  try {
    const tx = await run.send(request(amountIn, (out * 98n) / 100n));
    return { ethIn: amountIn.toString(), out: out.toString(), tx };
  } catch (e) {
    if (e instanceof NothingSpent) await purse.count(coin, -amountIn).catch(() => undefined);
    throw e;
  }
}

/**
 * Shares out each coin's holder rewards that hold enough, fullest first. A coin that fails is noted and skipped. `all` is
 * false when some still have to be shared.
 */
async function shares(
  pub: PublicClient,
  send: Send,
  hub: Address,
  from: Address,
  late: () => boolean,
  errors: string[],
): Promise<{ done: NonNullable<FlywheelReport["shares"]>; all: boolean }> {
  const count = (await pub.readContract({ address: hub, abi: holderRewardsAbi, functionName: "rewardCoinsLength" })) as bigint;
  if (count === 0n) return { done: [], all: true };
  const coins = (await pub.multicall({
    allowFailure: false,
    contracts: Array.from({ length: Number(count) }, (_, i) => ({ address: hub, abi: holderRewardsAbi, functionName: "rewardCoins", args: [BigInt(i)] }) as const),
  })) as Address[];
  const rewards = (await pub.multicall({
    allowFailure: false,
    contracts: coins.map((c) => ({ address: hub, abi: holderRewardsAbi, functionName: "rewardsOf", args: [c] }) as const),
  })) as Address[];
  const pending = (await pub.multicall({
    allowFailure: false,
    contracts: rewards.map((r) => ({ address: r, abi: coinRewardsAbi, functionName: "pending" }) as const),
  })) as bigint[];
  const due = coins
    .map((coin, i) => ({ coin, rewards: rewards[i]!, pending: pending[i]! }))
    .filter((c) => c.pending >= MIN_SHARE)
    .sort((a, b) => (a.pending === b.pending ? 0 : a.pending > b.pending ? -1 : 1));

  const done: NonNullable<FlywheelReport["shares"]> = [];
  for (const { coin, rewards: r } of due.slice(0, MAX_SHARES)) {
    if (late()) break;
    try {
      const { result } = await pub.simulateContract({ address: r, abi: coinRewardsAbi, functionName: "share", account: from });
      const [toHolders, toBurner] = result as readonly [bigint, bigint];
      const tx = await send({ address: r, abi: coinRewardsAbi, functionName: "share" });
      done.push({ coin, toHolders: toHolders.toString(), toBurner: toBurner.toString(), tx });
    } catch (e) {
      errors.push(`share ${coin}: ${message(e)}`);
    }
  }
  return { done, all: done.length === due.length };
}

/**
 * Buys back and burns the coins whose burner holds enough, as many as a run may, the longest waiting first (`turns`, from
 * the book). A coin whose price has to settle doesn't use up a turn, and one that fails is noted and skipped.
 */
async function coinBurns(run: Run, burner: Address, turns: Record<string, number>, errors: string[]): Promise<NonNullable<FlywheelReport["coinBurns"]>> {
  const { pub } = run;
  const count = (await pub.readContract({ address: burner, abi: burnerAbi, functionName: "burningCoinsLength" })) as bigint;
  if (count === 0n) return [];
  const coins = (await pub.multicall({
    allowFailure: false,
    contracts: Array.from({ length: Number(count) }, (_, i) => ({ address: burner, abi: burnerAbi, functionName: "burningCoins", args: [BigInt(i)] }) as const),
  })) as Address[];
  const burners = (await pub.multicall({
    allowFailure: false,
    contracts: coins.map((c) => ({ address: burner, abi: burnerAbi, functionName: "burnerOf", args: [c] }) as const),
  })) as Address[];
  const pending = (await pub.multicall({
    allowFailure: false,
    contracts: burners.map((b) => ({ address: b, abi: coinBurnerAbi, functionName: "pending" }) as const),
  })) as bigint[];
  const due = burnOrder(
    coins.map((coin, i) => ({ coin, pending: pending[i]! })).filter((c) => c.pending >= MIN_BURN),
    turns,
  );

  const found = await markets(pub, due.map((c) => c.coin));

  const done: NonNullable<FlywheelReport["coinBurns"]> = [];
  let burns = 0;
  for (const { coin, pending: waiting } of due) {
    if (burns === MAX_COIN_BURNS || run.late()) {
      done.push({ coin, skipped: "this run is full, so its turn comes on the next" });
      continue;
    }
    try {
      const bought = await buyAndBurn(run, found.get(coin.toLowerCase())!, waiting, (amountIn, minOut) => ({
        address: burner,
        abi: burnerAbi,
        functionName: "burnCoin",
        args: [coin, amountIn, minOut],
      }));
      if (!("skipped" in bought)) burns++;
      done.push({ coin, ...bought });
    } catch (e) {
      errors.push(`burn ${coin}: ${message(e)}`);
    }
  }
  return done;
}

/* ------------------------------------------------------------------ hook coins */

/** Uniswap v4's own Swap log, on the pool manager. Its amounts are the swapper's: what they got is positive. */
const v4SwapEvent = parseAbiItem(
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
);
const HOOK_PAGE = 200n;
/** Coins dry-run in one call, and coins paid in one transaction. */
const HOOK_DRY = 25;
const HOOK_PAID = 12;

type HookCoin = { token: Address; id: Hex; wethIs0: boolean; key: ReturnType<typeof hookPoolKey> };

/** Every hook-launched coin, with its pool's key and id. */
async function hookCoins(pub: PublicClient): Promise<HookCoin[]> {
  const { launcher } = deployment.hooks!;
  const count = (await pub.readContract({ address: launcher, abi: hookLauncherAbi, functionName: "launchCount" })) as bigint;
  const coins: Omit<HookCoin, "id">[] = [];
  for (let at = 0n; at < count; at += HOOK_PAGE) {
    const page = await pub.readContract({ address: launcher, abi: hookLauncherAbi, functionName: "tokensPage", args: [at, HOOK_PAGE] });
    for (const launch of page) {
      const tokenIs0 = launch.key.currency0.toLowerCase() === launch.token.toLowerCase();
      coins.push({ token: launch.token, wethIs0: !tokenIs0, key: hookPoolKey(deployment, { token: launch.token, tokenIs0 }) });
    }
  }
  if (coins.length === 0) return [];
  const ids = (await pub.multicall({
    allowFailure: false,
    contracts: coins.map((c) => ({ address: launcher, abi: hookLauncherAbi, functionName: "poolIdOf", args: [c.token] }) as const),
  })) as Hex[];
  return coins.map((c, i) => ({ ...c, id: ids[i]! }));
}

/**
 * The day's work for hook coins. A dry run first says which coins have anything to move (the pool's fee to sweep, a
 * creator to pay, holders to pay); only those are sent, a few to a transaction, and one coin failing doesn't stop the
 * others. Then the hook's flywheel money goes to the burner and the platform's share to its wallet. `all` is false when
 * the run got late before every coin was done.
 */
async function hookFees(pub: PublicClient, send: Send, from: Address, late: () => boolean, errors: string[]) {
  const hooks = deployment.hooks!;
  const coins = await hookCoins(pub);
  const tx: string[] = [];
  const call = (target: Address, callData: Hex) => ({ target, allowFailure: true, callData });
  const claim = (c: HookCoin) => call(hooks.hook, encodeFunctionData({ abi: hookAbi, functionName: "claimCreatorFees", args: [c.key] }));
  const share = (c: HookCoin) => call(hooks.hook, encodeFunctionData({ abi: hookAbi, functionName: "distributeHolderRewards", args: [c.key] }));

  const due: HookCoin[] = [];
  for (const group of batches(coins, HOOK_DRY)) {
    const dry = await pub.simulateContract({
      address: giwaChain.contracts.multicall3.address,
      abi: multicall3Abi,
      functionName: "aggregate3",
      args: [group.flatMap((c) => [call(hooks.locker, encodeFunctionData({ abi: hookLockerAbi, functionName: "collectFees", args: [c.key] })), claim(c), share(c)])],
      account: from,
    } as Call);
    const result = dry.result as readonly { success: boolean; returnData: Hex }[];
    group.forEach((c, i) => {
      const [swept, paid, shared] = [result[i * 3]!, result[i * 3 + 1]!, result[i * 3 + 2]!];
      const toHook = swept.success ? decodeFunctionResult({ abi: hookLockerAbi, functionName: "collectFees", data: swept.returnData })[0] : 0n;
      const toCreator = paid.success ? decodeFunctionResult({ abi: hookAbi, functionName: "claimCreatorFees", data: paid.returnData }) : 0n;
      const toHolders = shared.success ? decodeFunctionResult({ abi: hookAbi, functionName: "distributeHolderRewards", data: shared.returnData }) : 0n;
      if (toHook >= MIN_SHARE || toCreator >= MIN_SHARE || toHolders >= MIN_SHARE) due.push(c);
    });
  }

  let paid = 0;
  let all = true;
  for (const group of batches(due, HOOK_PAID)) {
    if (late()) {
      all = false;
      break;
    }
    try {
      const hash = await send({ address: giwaChain.contracts.multicall3.address, abi: multicall3Abi, functionName: "aggregate3", args: [group.flatMap((c) => [claim(c), share(c)])] } as Call);
      if (hash) tx.push(hash);
      paid += group.length;
    } catch (e) {
      all = false;
      errors.push(`hook coins ${group[0]!.token}…: ${message(e)}`);
    }
  }

  // The hook's two shared pots, after the sweeps above have filled them.
  const [toFlywheel, toPlatform] = (await pub.multicall({
    allowFailure: false,
    contracts: [
      { address: hooks.hook, abi: hookAbi, functionName: "flywheelFees" },
      { address: hooks.hook, abi: hookAbi, functionName: "protocolFees" },
    ],
  })) as [bigint, bigint];
  for (const [amount, functionName] of [[toFlywheel, "sendFlywheel"], [toPlatform, "claimProtocolFees"]] as const) {
    if (amount < MIN_SHARE) continue;
    try {
      const hash = await send({ address: hooks.hook, abi: hookAbi, functionName } as Call);
      if (hash) tx.push(hash);
    } catch (e) {
      all = false;
      errors.push(`hook ${functionName}: ${message(e)}`);
    }
  }
  return { coins: coins.length, paid, toFlywheel: toFlywheel.toString(), toPlatform: toPlatform.toString(), tx, all };
}

/**
 * Buys back and burns the hook coins whose burn money has built up, on the same terms as every other burn and in the
 * same turn order, at most `room` of them. The hook does the buy itself, in its own pool, and pays no fee on it.
 */
async function hookBurns(run: Run, turns: Record<string, number>, room: number, errors: string[]): Promise<NonNullable<FlywheelReport["coinBurns"]>> {
  const { pub } = run;
  const hooks = deployment.hooks!;
  const coins = await hookCoins(pub);
  if (coins.length === 0) return [];
  const waiting = (await pub.multicall({
    allowFailure: false,
    contracts: coins.map((c) => ({ address: hooks.hook, abi: hookAbi, functionName: "burnFees", args: [c.id] }) as const),
  })) as bigint[];
  const due = burnOrder(
    coins.map((c, i) => ({ ...c, coin: c.token, pending: waiting[i]! })).filter((c) => c.pending >= MIN_BURN),
    turns,
  );
  if (due.length === 0) return [];

  const state = async (c: HookCoin) => {
    const [slot0, liquidity] = await pub.multicall({
      allowFailure: false,
      contracts: [
        { address: hooks.launcher, abi: hookLauncherAbi, functionName: "slot0Of", args: [c.token] },
        { address: hooks.launcher, abi: hookLauncherAbi, functionName: "liquidityOf", args: [c.token] },
      ],
    });
    return [slot0[0], liquidity] as const;
  };
  // As in `markets`: the prices are read before the logs, so a swap that slips in between is in the logs.
  const states = await Promise.all(due.map(state));
  const { number: to } = await pub.getBlock();
  const from = to > LOG_SPAN ? to - LOG_SPAN : 0n;
  const logs = await pub.getLogs({ address: hooks.poolManager, event: v4SwapEvent, args: { id: due.map((c) => c.id) }, fromBlock: from + 1n, toBlock: to, strict: true });

  const done: NonNullable<FlywheelReport["coinBurns"]> = [];
  let burns = 0;
  for (const [i, c] of due.entries()) {
    if (burns >= room || run.late()) {
      done.push({ coin: c.token, skipped: "this run is full, so its turn comes on the next" });
      continue;
    }
    try {
      const [now, locked] = states[i]!;
      const swaps = logs
        .filter((l) => l.args.id === c.id)
        // Turned round to read like a v3 pool's log: there, what the pool paid out is negative.
        .map((l) => ({ block: l.blockNumber, index: l.logIndex, amount0: -l.args.amount0, amount1: -l.args.amount1, sqrtPriceX96: l.args.sqrtPriceX96, liquidity: l.args.liquidity }));
      const average = averageCoinsPerEth(swaps, { from, to, now, wethIs0: c.wethIs0, locked });
      const market: Market = { coin: c.token, pool: c.token, fee: 0, wethIs0: c.wethIs0, locked, average, state: () => state(c) };
      const bought = await buyAndBurn(run, market, c.pending, (amountIn, minOut) => ({ address: hooks.hook, abi: hookAbi, functionName: "buybackAndBurn", args: [c.key, amountIn, minOut] }) as Call);
      if (!("skipped" in bought)) burns++;
      done.push({ coin: c.token, ...bought });
    } catch (e) {
      errors.push(`burn ${c.token}: ${message(e)}`);
    }
  }
  return done;
}

async function sweep(pub: PublicClient, send: Send) {
  // Every coin on every DEX: the first DEX's coins pay only their creator and the platform, but sweeping them too means
  // every creator's fees arrive daily without a claim.
  const all = dexesOf(deployment);
  const count = (await pub.readContract({ address: deployment.factory, abi: factoryAbi, functionName: "allTokensLength" })) as bigint;
  const tokens = (await pub.multicall({
    allowFailure: false,
    contracts: Array.from({ length: Number(count) }, (_, i) => ({ address: deployment.factory, abi: factoryAbi, functionName: "allTokens", args: [BigInt(i)] }) as const),
  })) as Address[];
  const pools = (await pub.multicall({
    allowFailure: false,
    contracts: tokens.map((t) => ({ address: deployment.factory, abi: factoryAbi, functionName: "getPool", args: [t] }) as const),
  })) as { uniPool: Address; positionId: bigint }[];
  const factories = (await pub.multicall({
    allowFailure: true,
    contracts: pools.map((p) => ({ address: p.uniPool, abi: poolAbi, functionName: "factory" }) as const),
  })) as { result?: Address }[];

  const tx: string[] = [];
  let positions = 0;
  for (const dex of all) {
    const ids = pools.filter((_, i) => factories[i]?.result?.toLowerCase() === dex.uniFactory.toLowerCase()).map((p) => p.positionId);
    positions += ids.length;
    for (const chunk of batches(ids, 40)) {
      const hash = await send({ address: dex.locker, abi: lockerAbi, functionName: "collectFeesBatch", args: [chunk] });
      if (hash) tx.push(hash);
    }
  }
  return { positions, tx };
}

async function payout(pub: PublicClient, send: Send, nowSec: number, dry: boolean): Promise<FlywheelReport["payout"]> {
  const fw = deployment.flywheel!;
  const period = periodOf(nowSec) - 1;
  const store = book();
  const loaded = await store.load();
  let plan = loaded.doc?.plans?.[String(period)];

  if (!plan) {
    if (await batchDone(pub, period, 0)) return { skipped: `day ${periodDate(period)} was already paid` };
    const [, toHolders] = (await pub.readContract({ address: fw.address, abi: flywheelAbi, functionName: "pending" })) as readonly [bigint, bigint];
    if (toHolders === 0n) return { skipped: "the holder half is empty" };
    const weights = await holderWeights(pub, period);
    const payouts = shareOut(toHolders, weights);
    if (payouts.length === 0) return { skipped: `no wallet averaged ${MIN_HOLD / 10n ** 18n} CHIMI on ${periodDate(period)}` };
    plan = { period, total: toHolders.toString(), payouts: payouts.map((p) => [p.wallet, p.amount.toString()]), at: Date.now() };
    if (!dry) {
      const doc: Book = { ...(loaded.doc ?? { plans: {} }), plans: keepRecent({ ...(loaded.doc?.plans ?? {}), [String(period)]: plan }) };
      if (!(await store.save(doc, loaded.rev))) throw new Error("the plan changed under this run; try again");
    }
  }

  const tx: string[] = [];
  const groups = batches(plan.payouts, BATCH);
  for (let b = 0; b < groups.length; b++) {
    if (await batchDone(pub, period, b)) continue;
    const group = groups[b]!;
    const hash = await send({
      address: fw.address,
      abi: flywheelAbi,
      functionName: "distribute",
      args: [BigInt(period), BigInt(b), group.map(([w]) => w as Address), group.map(([, a]) => BigInt(a))],
    });
    if (hash) tx.push(hash);
  }
  return { period, date: periodDate(period), total: plan.total, wallets: plan.payouts.length, tx };
}

const batchDone = async (pub: PublicClient, period: number, batch: number) =>
  (await pub.readContract({ address: deployment.flywheel!.address, abi: flywheelAbi, functionName: "batchDone", args: [BigInt(period), BigInt(batch)] })) as boolean;

/**
 * Each eligible wallet's average CHIMI over the day. Balances are read at the latest block and walked back through
 * CHIMI's transfers since the day began. The wallets are everyone the explorer lists as a holder plus everyone in
 * those transfers; if the explorer can't be read, the day isn't paid rather than paid to a partial list.
 */
async function holderWeights(pub: PublicClient, period: number): Promise<Map<string, bigint>> {
  const fw = deployment.flywheel!;
  const { start, end } = periodBounds(period);
  const latest = await pub.getBlock();
  const fromBlock = await firstBlockAtOrAfter(pub, start, latest);

  const raw: { from: string; to: string; value: bigint; block: bigint; index: number }[] = [];
  for (let from = fromBlock; from <= latest.number; from += LOG_SPAN) {
    const to = from + LOG_SPAN - 1n < latest.number ? from + LOG_SPAN - 1n : latest.number;
    const logs = await pub.getLogs({ address: fw.chimi, event: transferEvent, fromBlock: from, toBlock: to });
    for (const l of logs) raw.push({ from: l.args.from!.toLowerCase(), to: l.args.to!.toLowerCase(), value: l.args.value!, block: l.blockNumber!, index: l.logIndex! });
  }
  // Each transfer at its block's own time.
  const blocks = [...new Set(raw.map((t) => t.block))];
  const stamps = new Map<bigint, number>();
  for (const chunk of batches(blocks, 200)) {
    const got = await Promise.all(chunk.map((b) => pub.getBlock({ blockNumber: b })));
    got.forEach((blk) => stamps.set(blk.number, Number(blk.timestamp)));
  }
  const transfers: ChimiTransfer[] = raw.map((t) => ({ ...t, time: stamps.get(t.block)! }));

  const wallets = new Set<string>([...(await explorerHolders(fw.chimi)), ...transfers.flatMap((t) => [t.from, t.to])]);
  wallets.delete(ZERO);
  const list = [...wallets] as Address[];
  const balances = (await pub.multicall({
    allowFailure: false,
    blockNumber: latest.number,
    contracts: list.map((w) => ({ address: fw.chimi, abi: erc20Abi, functionName: "balanceOf", args: [w] }) as const),
  })) as bigint[];
  const now = new Map(list.map((w, i) => [w.toLowerCase(), balances[i]!]));
  const averages = averageBalances(now, transfers, start, end);

  const excluded = await excludedWallets(pub);
  const candidates = eligible(averages, excluded);
  // Pools, lockers and other contracts aren't holders. A wallet with an EIP-7702 delegation still is.
  const codes = await Promise.all([...candidates.keys()].map((w) => pub.getCode({ address: w as Address }).catch(() => undefined)));
  const out = new Map<string, bigint>();
  [...candidates.entries()].forEach(([w, avg], i) => {
    if (!isContractCode(codes[i])) out.set(w, avg);
  });
  return out;
}

/** The first block whose time is at or after `ts`, by binary search on block times. */
async function firstBlockAtOrAfter(pub: PublicClient, ts: number, latest: { number: bigint; timestamp: bigint }): Promise<bigint> {
  if (Number(latest.timestamp) < ts) return latest.number + 1n;
  // About five days of one-second blocks back is plenty for yesterday; widen to the start if the chain is slower.
  let lo = latest.number > 400_000n ? latest.number - 400_000n : 0n;
  if (lo > 0n && Number((await pub.getBlock({ blockNumber: lo })).timestamp) >= ts) lo = 0n;
  let hi = latest.number;
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    if (Number((await pub.getBlock({ blockNumber: mid })).timestamp) < ts) lo = mid + 1n;
    else hi = mid;
  }
  return lo;
}

/** The addresses that never earn: burn and zero, the flywheel, every DEX contract, the pad and the platform. */
async function excludedWallets(pub: PublicClient): Promise<Set<string>> {
  const out = new Set<string>([DEAD, ZERO, deployment.flywheel!.address, deployment.factory, deployment.bpsSource]);
  for (const d of dexesOf(deployment)) for (const a of [d.uniFactory, d.positionManager, d.swapRouter, d.locker]) out.add(a);
  const owner = await pub.readContract({ address: deployment.factory, abi: ownerAbi, functionName: "owner" }).catch(() => undefined);
  if (owner) out.add(owner);
  return new Set([...out].map((a) => a.toLowerCase()));
}

/** Every CHIMI holder the explorer knows, all pages. Throws when the explorer can't be read. */
async function explorerHolders(token: Address): Promise<string[]> {
  const base = `${giwaChain.blockExplorers.default.url}/api/v2/tokens/${token}/holders`;
  const out: string[] = [];
  let next = "";
  for (let page = 0; page < 50; page++) {
    const res = await fetch(base + next, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`explorer holders ${res.status}`);
    const body = (await res.json()) as { items?: { address?: { hash?: string } }[]; next_page_params?: Record<string, string | number> | null };
    for (const item of body.items ?? []) if (item.address?.hash) out.push(item.address.hash.toLowerCase());
    if (!body.next_page_params) return out;
    next = "?" + new URLSearchParams(Object.entries(body.next_page_params).map(([k, v]) => [k, String(v)])).toString();
  }
  throw new Error("explorer holders: too many pages");
}

/** The last two weeks of plans are kept; older days are settled for good. */
function keepRecent(plans: Record<string, Plan>): Record<string, Plan> {
  const keys = Object.keys(plans).map(Number).sort((a, b) => b - a).slice(0, 14);
  return Object.fromEntries(keys.map((k) => [String(k), plans[String(k)]!]));
}

/**
 * Saves what a run did. A run without a payout keeps showing the day's, which says which day it is for, and one that
 * couldn't look keeps it known that the day's limit for CHIMI is spent.
 */
async function saveReport(report: FlywheelReport, daily: DayDone) {
  const store = book();
  for (let attempt = 0; attempt < 3; attempt++) {
    const loaded = await store.load();
    const was = loaded.doc;
    const burned = (report.coinBurns ?? []).flatMap((b) => ("skipped" in b ? [] : [[b.coin.toLowerCase(), report.at] as const]));
    const doc: Book = {
      plans: was?.plans ?? {},
      lastRun: { ...report, payout: report.payout ?? was?.lastRun?.payout, chimiDone: report.chimiDone ?? was?.lastRun?.chimiDone },
      daily,
      turns: { ...was?.turns, ...Object.fromEntries(burned) },
    };
    if (await store.save(doc, loaded.rev)) return;
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]!.slice(0, 300) : String(e));
