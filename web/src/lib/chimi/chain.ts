import { defineChain, parseAbi, zeroAddress, type Address } from "viem";
import bundledDeployment from "../../../public/deployments.json";
import { NETWORK } from "@/lib/chimi/network";

/** The chain this build runs on (lib/chimi/network.ts, picked by deployments.json's chainId). */
export const giwaChain = defineChain({
  id: NETWORK.id,
  name: NETWORK.name,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [NETWORK.rpc] } },
  blockExplorers: { default: NETWORK.explorer },
  contracts: { multicall3: { address: NETWORK.multicall3 } },
  testnet: NETWORK.testnet,
});

/**
 * The first DEX's fee: what a coin whose pool fee couldn't be read is taken to pay. 1% on GIWA Sepolia, where the
 * first coins launched; a deployment with one DEX (mainnet) has only that DEX's fee.
 */
export const POOL_FEE: number = (bundledDeployment as { dexes?: { fee: number }[] }).dexes?.[0]?.fee ?? 10_000;

export const factoryAbi = parseAbi([
  "function createTokenMemeInstantQuoteWithEth(string name, string symbol) payable returns (address token)",
  "function createTokenWithEth(string name, string symbol, bool burnOwnCoin) payable returns (address token)",
  "function createTokenWithEthLocked(string name, string symbol, bool burnOwnCoin, uint64 lockCliff, uint64 lockVesting) payable returns (address token, uint256 lockId)",
  "function launch(string name, string symbol, bool burnOwnCoin, bool holderRewards) payable returns (address token)",
  "function launchLocked(string name, string symbol, bool burnOwnCoin, bool holderRewards, uint64 lockCliff, uint64 lockVesting) payable returns (address token, uint256 lockId)",
  "struct Launch { string name; string symbol; bool burnOwnCoin; uint16 holderRewardBps; uint32 antiSnipeSeconds; uint64 lockCliff; uint64 lockVesting; }",
  "function launchCoin(Launch p) payable returns (address token, uint256 lockId)",
  "function maxHolderRewardBps(bool burnOwnCoin) view returns (uint16)",
  "event AntiSnipeChoice(address indexed token, uint32 antiSnipeSeconds)",
  "event FeeChoice(address indexed token, bool burnsOwnCoin, address burner)",
  "event HolderRewardsChoice(address indexed token, address rewards, uint16 holderBps, uint16 burnBps)",
  "function allTokensLength() view returns (uint256)",
  "function allTokens(uint256) view returns (address)",
  "function getPool(address token) view returns ((address creator, address uniPool, uint256 positionId, uint128 liquidity, int24 tickLower, int24 tickUpper))",
  "function creationFeeDue(address creator) view returns (uint256)",
  "event InstantQuoteTokenCreated(address indexed token, address indexed creator, address pool, uint256 positionId)",
  "function launchVirtualQuote() view returns (uint256)",
  "function QUOTE() view returns (address)",
  "function poolFee() view returns (uint24)",
]);

/** The creator first-buy lock (contracts/src/ChimiCreatorLock.sol). */
export const creatorLockAbi = parseAbi([
  "struct Lock { address token; address creator; uint128 amount; uint128 claimed; uint64 start; uint64 cliffEnd; uint64 vestEnd; }",
  "function lockCount() view returns (uint256)",
  "function getLock(uint256 id) view returns (Lock)",
  "function locksOfToken(address token) view returns (uint256[])",
  "function locksOfCreator(address creator) view returns (uint256[])",
  "function locksPage(uint256 start, uint256 count) view returns (Lock[])",
  "function claimable(uint256 id) view returns (uint256)",
  "function claim(uint256 id) returns (uint256 amount)",
  "event Locked(uint256 indexed id, address indexed token, address indexed creator, uint256 amount, uint64 start, uint64 cliffEnd, uint64 vestEnd)",
  "event Claimed(uint256 indexed id, address indexed creator, uint256 amount)",
]);

export const erc20Abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
]);

export const poolAbi = parseAbi([
  "function token0() view returns (address)",
  "function fee() view returns (uint24)",
  "function factory() view returns (address)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8 feeProtocol, bool unlocked)",
]);

export const routerAbi = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
  "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
]);

/**
 * A swap addressed here stays in the router, so the next call in the same transaction can unwrap it
 * and pay the seller in ETH. (SwapRouter02 reads address 2 as "this contract".)
 */
export const ROUTER_KEEPS: Address = "0x0000000000000000000000000000000000000002";

export const lockerAbi = parseAbi([
  "function collectFees(uint256 tokenId) returns (uint256 amount0, uint256 amount1)",
  "function collectFeesBatch(uint256[] tokenIds)",
  "function creatorSplits(uint256 tokenId) view returns (address wallet, uint16 bps)",
  "function stakerSplits(uint256 tokenId) view returns (address wallet, uint16 bps)",
  "function locks(uint256 tokenId) view returns (address beneficiary, uint64 unlockTime, bool withdrawn, address backingWallet, uint16 backingBps)",
  // A creator's or the platform's share that reached a plain wallet as ETH (a locker with `ethPayouts`).
  "event PaidInEth(address indexed to, uint256 amount)",
]);

export const tipsAbi = parseAbi([
  "function tip(address token, string message) payable",
  "function withdraw()",
  "function owed(address) view returns (uint256)",
  "function MIN_TIP() view returns (uint256)",
  "event Tipped(address indexed token, address indexed from, address indexed creator, uint256 amount, uint256 fee, string message)",
]);

/** The CHIMI buyback-burn and holder rewards (contracts/src/ChimiFlywheel.sol), for coins launched before the fee choice. */
export const flywheelAbi = parseAbi([
  "function pending() view returns (uint256 toBurn, uint256 toHolders)",
  "function burnBucket() view returns (uint256)",
  "function holderBucket() view returns (uint256)",
  "function totalIn() view returns (uint256)",
  "function totalSpentOnBurns() view returns (uint256)",
  "function totalChimiBurned() view returns (uint256)",
  "function totalPaid() view returns (uint256)",
  "function paidTo(address) view returns (uint256)",
  "function batchDone(uint256 period, uint256 batch) view returns (bool)",
  "function keeper() view returns (address)",
  "function sync()",
  "function buybackAndBurn(uint256 amountIn, uint256 minOut) returns (uint256 out)",
  "function distribute(uint256 period, uint256 batch, address[] to, uint256[] amounts) returns (uint256 sent)",
  "event Paid(uint256 indexed period, address indexed to, uint256 amount)",
  "event BoughtAndBurned(uint256 ethIn, uint256 chimiBurned)",
]);

/** The burns in launch fees (contracts/src/ChimiBurner.sol): 5% of every new coin's ETH fees buys CHIMI and burns it, and a coin
 *  whose creator ticked "burn my coin" has its own CoinBurner that spends 10% on the coin itself. */
export const burnerAbi = parseAbi([
  "function pendingChimi() view returns (uint256)",
  "function totalSpentOnChimi() view returns (uint256)",
  "function totalChimiBurned() view returns (uint256)",
  "function burnerOf(address coin) view returns (address)",
  "function burningCoinsLength() view returns (uint256)",
  "function burningCoins(uint256) view returns (address)",
  "function keeper() view returns (address)",
  "function burnChimi(uint256 amountIn, uint256 minOut) returns (uint256 out)",
  "function burnCoin(address coin, uint256 amountIn, uint256 minOut) returns (uint256 spent, uint256 out)",
  "event ChimiBoughtAndBurned(uint256 ethIn, uint256 chimiBurned)",
  "event CoinBoughtAndBurned(address indexed coin, uint256 wethIn, uint256 coinsBurned)",
]);

/** "Rewards to holders" (contracts/src/ChimiHolderRewards.sol): each such coin's CoinRewards, created at launch. */
export const holderRewardsAbi = parseAbi([
  "function rewardsOf(address coin) view returns (address)",
  "function rewardCoinsLength() view returns (uint256)",
  "function rewardCoins(uint256) view returns (address)",
]);

/** A coin's CoinRewards: takes the lock's leg as WETH; `share` passes the holders' part into the coin as ETH and the
 *  burn's part (when the coin also burns itself) to its CoinBurner. Anyone may call `share`. */
export const coinRewardsAbi = parseAbi([
  "function config() view returns (address coin, address burner, uint16 burnBps)",
  "function pending() view returns (uint256)",
  "function totalToHolders() view returns (uint256)",
  "function totalToBurner() view returns (uint256)",
  "function share() returns (uint256 toHolders, uint256 toBurner)",
]);

/** A coin launched with holder rewards (contracts/src/ChimiCoin.sol): holders claim their ETH from the coin itself. */
export const chimiCoinAbi = parseAbi([
  "function rewardsOf(address holder) view returns (uint256)",
  "function rewardsClaimed(address holder) view returns (uint256)",
  "function claimRewards(address holder) returns (uint256 amount)",
  "function totalRewardsDistributed() view returns (uint256)",
  "function pendingRewards() view returns (uint256)",
  "function earningSupply() view returns (uint256)",
  "function excluded(address account) view returns (bool)",
  "event RewardsClaimed(address indexed holder, uint256 amount)",
]);

/** Anti-snipe on a coin launched with it (contracts/src/ChimiCoinV2.sol). Older coins have none of these. */
export const antiSnipeAbi = parseAbi([
  "function ANTI_SNIPE_SECONDS() view returns (uint32)",
  "function antiSnipeStart() view returns (uint40)",
  "function antiSnipeBurned() view returns (uint256)",
  "event AntiSnipeBurned(address indexed buyer, uint256 burned, uint256 kept)",
]);

export const coinBurnerAbi = parseAbi([
  "function pending() view returns (uint256)",
  "function totalSpent() view returns (uint256)",
  "function totalBurned() view returns (uint256)",
]);

export const wethAbi = parseAbi([
  "function deposit() payable",
  "function withdraw(uint256 wad)",
  "function balanceOf(address) view returns (uint256)",
]);

export const positionManagerAbi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function tokenOfOwnerByIndex(address owner, uint256 index) view returns (uint256)",
  "function refundETH() payable",
  "function positions(uint256 tokenId) view returns (uint96 nonce, address operator, address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1)",
  "function mint((address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint256 amount0Desired, uint256 amount1Desired, uint256 amount0Min, uint256 amount1Min, address recipient, uint256 deadline) params) payable returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
  "function increaseLiquidity((uint256 tokenId, uint256 amount0Desired, uint256 amount1Desired, uint256 amount0Min, uint256 amount1Min, uint256 deadline) params) payable returns (uint128 liquidity, uint256 amount0, uint256 amount1)",
  "function decreaseLiquidity((uint256 tokenId, uint128 liquidity, uint256 amount0Min, uint256 amount1Min, uint256 deadline) params) payable returns (uint256 amount0, uint256 amount1)",
  "function collect((uint256 tokenId, address recipient, uint128 amount0Max, uint128 amount1Max) params) payable returns (uint256 amount0, uint256 amount1)",
  "function burn(uint256 tokenId) payable",
  "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
  "function sweepToken(address token, uint256 amountMinimum, address recipient) payable",
  "function multicall(bytes[] data) payable returns (bytes[] results)",
]);

/*
 * Hook launches (../hooks): coins launched on Uniswap v4 through Chimi's own hook. There is no pool contract and no
 * position id: a coin is known by its address, and its v4 pool by a key the launcher keeps.
 */
const POOL_KEY = "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }";

export const hookLauncherAbi = parseAbi([
  POOL_KEY,
  "struct Launch { address token; address creator; uint64 createdAt; uint16 creatorShareBps; uint256 startMcapWei; PoolKey key; string metadataURI; }",
  "struct CreateParams { string name; string symbol; string metadataURI; uint256 startMcapWei; uint64 lockCliff; uint64 lockVesting; bool burnOwnCoin; uint16 holderRewardBps; uint32 antiSnipeSeconds; }",
  "function create(CreateParams p) payable returns (address token)",
  "function quoteLaunch(CreateParams p, address creator, uint256 firstBuyEth) view returns (address predictedToken, uint160 sqrtPriceX96, int24 startTick, uint256 firstBuyTokens)",
  "function creationFee() view returns (uint256)",
  "function windowDuration() view returns (uint64)",
  "function windowMaxWalletBps() view returns (uint16)",
  "function launchCount() view returns (uint256)",
  "function tokensPage(uint256 offset, uint256 count) view returns (Launch[] page)",
  "function getLaunch(address token) view returns (Launch l)",
  "function poolIdOf(address token) view returns (bytes32)",
  "function slot0Of(address token) view returns (uint160 sqrtPriceX96, int24 tick)",
  "function reservesOf(address token) view returns (uint256 ethInPool, uint256 tokensInPool)",
  "function liquidityOf(address token) view returns (uint128 liquidity)",
  "function maxHolderRewardBps(bool burnOwnCoin) pure returns (uint16)",
  "event TokenLaunched(address indexed token, address indexed creator, bytes32 indexed poolId, uint256 startMcapWei, uint16 creatorShareBps, uint16 burnBps, uint16 holderBps, uint32 antiSnipeSeconds, uint256 firstBuyEth, uint256 firstBuyTokens, string metadataURI)",
  "error HolderShareTooHigh()",
  "error LockTooLong()",
  "error BadParams()",
  "error McapOutOfRange()",
  "error CreationFeeNotPaid()",
]);

export const hookRouterAbi = parseAbi([
  "function buyExactIn(address token, uint256 minOut, address to, uint256 deadline) payable returns (uint256 out)",
  "function sellExactIn(address token, uint256 amountIn, uint256 minOut, address to, uint256 deadline) returns (uint256 out)",
  "function quoteBuyExactIn(address token, uint256 amountIn) returns (uint256 out)",
  "function quoteSellExactIn(address token, uint256 amountIn) returns (uint256 out)",
  "event ChimiSwap(address indexed token, address indexed trader, bool buy, uint256 amountIn, uint256 amountOut, uint160 sqrtPriceX96)",
  "error Expired()",
  "error TooLittleOut()",
  "error MaxWalletExceeded()",
]);

/**
 * A hook coin's first-minute wallet limit (ChimiToken.MaxWalletExceeded). Uniswap wraps the coin's refusal in an error
 * of its own, so the limit is recognised by its selector wherever it sits in what the node sent back.
 */
export const WALLET_LIMIT_SELECTOR = "2ce93b59";

export const hookAbi = parseAbi([
  POOL_KEY,
  "function hookFeeBps() view returns (uint16)",
  "function poolFee() view returns (uint24)",
  "function keeper() view returns (address)",
  "function launchConfig(bytes32 poolId) view returns (address creator, uint16 creatorShareBps, bool exists, bool quoteIs0, uint16 burnBps, uint16 holderBps)",
  "function antiSnipe(bytes32 poolId) view returns (uint40 start, uint32 duration)",
  "function creatorFees(bytes32 poolId) view returns (uint256)",
  "function holderFees(bytes32 poolId) view returns (uint256)",
  "function snipeFees(bytes32 poolId) view returns (uint256)",
  "function burnFees(bytes32 poolId) view returns (uint256)",
  "function coinBurned(bytes32 poolId) view returns (uint256)",
  "function holderRewardsSent(bytes32 poolId) view returns (uint256)",
  "function protocolFees() view returns (uint256)",
  "function flywheelFees() view returns (uint256)",
  "function flywheelSent() view returns (uint256)",
  "function claimCreatorFees(PoolKey key) returns (uint256 amount)",
  "function claimProtocolFees() returns (uint256 amount)",
  "function sendFlywheel() returns (uint256 amount)",
  "function distributeHolderRewards(PoolKey key) returns (uint256 amount)",
  "function buybackAndBurn(PoolKey key, uint256 amountIn, uint256 minOut) returns (uint256 burned)",
  "event CreatorFeesClaimed(bytes32 indexed poolId, address indexed to, uint256 amount)",
  "event PaidInEth(address indexed to, uint256 amount)",
  "event CoinBurned(bytes32 indexed poolId, address indexed by, uint256 quoteIn, uint256 tokensBurned)",
  "event SnipeFeeAccrued(bytes32 indexed poolId, uint256 amount)",
]);

export const hookLockerAbi = parseAbi([POOL_KEY, "function collectFees(PoolKey key) returns (uint256 quoteCollected, uint256 tokensBurned)"]);

/**
 * Liquidity of your own on a hook coin's pool (../hooks ChimiLiquidity): what the Liquidity pages add, remove and
 * collect through. A position is a wallet, a coin and two ticks; there is no position id.
 */
export const hookLiquidityAbi = parseAbi([
  "struct Position { address owner; address token; int24 tickLower; int24 tickUpper; uint128 liquidity; uint256 eth; uint256 tokens; uint256 ethFees; uint256 tokenFees; }",
  "function add(address token, int24 tickLower, int24 tickUpper, uint256 ethDesired, uint256 tokensDesired, uint256 ethMin, uint256 tokensMin, uint256 deadline) payable returns (uint128 liquidity, uint256 eth, uint256 tokens)",
  "function remove(address token, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 ethMin, uint256 tokensMin, bool asEth, uint256 deadline) returns (uint256 eth, uint256 tokens)",
  "function collect(address token, int24 tickLower, int24 tickUpper, bool asEth) returns (uint256 ethFees, uint256 tokenFees)",
  "function positionsOf(address owner) view returns (Position[] list)",
  "function addedTo(address token, uint256 offset, uint256 count) view returns (uint256 eth, uint256 tokens, uint256 positions)",
  "error Expired()",
  "error BadValue()",
  "error NothingToAdd()",
  "error NoPosition()",
  "error PriceMoved()",
  "error NativeTransferFailed()",
]);

/** The fee tier a v4 pool with a hook-set fee carries in its key. */
export const HOOK_POOL_FEE_FLAG = 0x800000;
/** A hook coin's pool spacing (the launcher's constant). */
export const HOOK_TICK_SPACING = 200;

export const FULL_RANGE = { lower: -887200, upper: 887200 } as const;

/** One of the DEXes Chimi coins trade on: a copy of Uniswap v3 with its position manager, router and locker. */
export type Dex = {
  fee: number;
  tickSpacing: number;
  uniFactory: Address;
  positionManager: Address;
  swapRouter: Address;
  locker: Address;
};

export type Deployment = {
  chainId: number;
  name: string;
  weth: Address;
  /** The first DEX's addresses (kept at the top level for everything written before there were two). */
  uniFactory: Address;
  positionManager: Address;
  swapRouter: Address;
  bpsSource: Address;
  locker: Address;
  factory: Address;
  /** Every DEX, oldest first; new coins launch on the last. Absent before the second DEX. */
  dexes?: Dex[];
  /** The CHIMI buyback-burn and holder rewards, fed by coins launched on the 2% DEX before the fee choice. */
  flywheel?: { address: Address; chimi: Address; keeper: Address; minHold: string };
  /**
   * The burns in launch fees (ChimiBurner): the 5% CHIMI burn every coin launched since pays, and each burning coin's own
   * burner. Its presence means launches offer the choice. `block` is about when it was deployed.
   */
  burner?: { address: Address; chimi: Address; keeper: Address; block: number };
  /** Tips to creators while they stream (90% creator / 10% platform). Absent until it's deployed. */
  tips?: { address: Address; block: number };
  /**
   * Where creators' locked first buys are held (ChimiCreatorLock; the pad is ChimiPadV3). Its presence means launches
   * offer to lock the first buy. Absent until it's deployed.
   */
  creatorLock?: { address: Address; block: number };
  /**
   * "Rewards to holders" (ChimiHolderRewards; the pad is ChimiPadV4). Its presence means launches offer the box, and
   * launch through `launch`/`launchLocked`. Absent until it's deployed.
   */
  holderRewards?: { address: Address; block: number };
  /**
   * The lockers pay a creator's and the platform's share of the ETH side as ETH when the wallet is a plain one (a
   * contract still gets wrapped ETH). Absent while they pay wrapped ETH to everyone. `block` is about when they
   * were upgraded.
   */
  ethPayouts?: { block: number };
  /**
   * The holders' share a creator picks and anti-snipe (the pad is ChimiPadV5; launches go through `launchCoin`).
   * Absent until it's deployed. `coinCode` holds the coins' creation code for the pad.
   */
  launchOptions?: { coinCode: Address; block: number };
  /**
   * Hook launches (../hooks): Uniswap v4 with Chimi's own hook, where the fees and anti-snipe live. Its presence means
   * new coins launch there (`launcher.create`) and trade through `router`; coins from before stay on their DEX.
   * `poolManager` is Chimi's own copy of Uniswap v4's, and holds every hook coin's liquidity.
   * `liquidity` is the contract the Liquidity pages work through on a hook coin's pool; absent until it's deployed,
   * and until then those pages leave hook coins out.
   */
  hooks?: { poolManager: Address; launcher: Address; hook: Address; router: Address; locker: Address; firstBuyLock: Address; coinFactory: Address; liquidity?: Address; block: number };
};

/** A hook coin's v4 pool key, as the launcher made it: wrapped ETH and the coin in address order, the fee set by the hook. */
export function hookPoolKey(d: Deployment, coin: { token: Address; tokenIs0: boolean }) {
  if (!d.hooks) throw new Error("Hook launches aren't on this deployment.");
  return {
    currency0: coin.tokenIs0 ? coin.token : d.weth,
    currency1: coin.tokenIs0 ? d.weth : coin.token,
    fee: HOOK_POOL_FEE_FLAG,
    tickSpacing: HOOK_TICK_SPACING,
    hooks: d.hooks.hook,
  } as const;
}

/** What a trade on a hook coin costs, in hundredths of a bip: the hook's 1% and the pool's 1%. */
export const HOOK_COIN_FEE = 20_000;
/** The pool's own 1% of that: the part liquidity in the pool earns. The hook's 1% goes to the coin's fee split. */
export const HOOK_LP_FEE = 10_000;

/** The hook launches in the deployment this build shipped with, for code that runs before the page has fetched its own. */
export const BUNDLED_HOOKS = (bundledDeployment as unknown as Deployment).hooks;

/** The DEXes, oldest first. A deployment from before the second one has just its first. */
export function dexesOf(d: Deployment): Dex[] {
  if (d.dexes && d.dexes.length > 0) return d.dexes;
  return [{ fee: POOL_FEE, tickSpacing: 200, uniFactory: d.uniFactory, positionManager: d.positionManager, swapRouter: d.swapRouter, locker: d.locker }];
}

/** Where new coins launch. */
export const launchDex = (d: Deployment): Dex => dexesOf(d).at(-1)!;

/**
 * The DEX a coin trades on: the one whose factory made its pool, else the one with its fee, else the first. A coin
 * read before its pool's factory is known falls back by fee, which tells the two DEXes apart (1% and 2%).
 */
export function dexOf(d: Deployment, coin: { uniFactory?: string; fee?: number }): Dex {
  const all = dexesOf(d);
  const byFactory = coin.uniFactory && all.find((x) => x.uniFactory.toLowerCase() === coin.uniFactory!.toLowerCase());
  if (byFactory) return byFactory;
  return all.find((x) => x.fee === coin.fee) ?? all[0]!;
}

export function isDeployed(d: Deployment): boolean {
  return d.factory !== zeroAddress && d.swapRouter !== zeroAddress;
}
