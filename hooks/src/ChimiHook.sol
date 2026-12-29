// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseHook} from "@uniswap/v4-periphery/src/utils/BaseHook.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary, toBeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IWETH} from "./interfaces/IWETH.sol";

/// @notice Chimi's Uniswap v4 hook: two down-only fees, Chimi's fee split, coin burns, the CHIMI flywheel, and
/// anti-snipe.
/// @dev Every pool here is a dynamic-fee pool owned by this hook. Each trade pays two fees:
///  - the POOL fee (`poolFee`, Uniswap LP fee, starts at 1%), set on every swap through the v4 fee override.
///    It accrues to the locked launch position; the locker collects it (`ChimiLocker.collectFees`), sends the
///    quote (wrapped ETH) side here to be split, and burns the coin side.
///  - the HOOK fee (`hookFeeBps`, starts at 1%), taken here on the quote side of every swap.
/// Both can only be LOWERED by the owner, never raised, and never above 1%.
/// All quote-side fees (hook fee + collected pool fee) split the same way, fixed per launch by the creator's two
/// choices: "burn my coin" (10% buys back and burns the coin) and the holders' share (any share the creator picks,
/// paid in ETH to the coin's holders; 10% as the form starts, up to everything the creator would keep). As the form
/// starts: 60 creator / 10 holders / 10 burn / 15 platform / 5 CHIMI flywheel. What neither the burn nor the holders
/// take is the creator's (80 with both off, 0 when the holders get it all). Platform 15 and flywheel 5 never change.
/// This is the split of Chimi's first pad (../contracts), so a coin's page reads the same for both.
/// Fees accrue as ERC-6909 claims on the PoolManager and are paid out through burn + take:
///  - the creator's and the platform's shares are paid in ETH to a plain wallet and in wrapped ETH to a contract,
///    as Chimi's lockers pay them (`_payOut`);
///  - burn money waits here until a keeper (or, for its own coin, the creator) spends it on a buyback with a minimum
///    out; the bought coins go to 0x…dEaD;
///  - flywheel money goes to `flywheel` (Chimi's burner, which buys $CHIMI on its own pool and burns it) as wrapped
///    ETH, whenever anyone calls `sendFlywheel`.
/// Anti-snipe (optional, per launch, fixed at launch): for `duration` seconds after the launch, buys pay an extra
/// fee so the hook side takes 99% at the start, falling in a straight line to the normal hook fee. Sells never pay
/// it, and the creator's first buy is made before it starts. The extra goes to the coin's holders, held here until
/// the fall ends (so a buyer can't buy, share it out and claim it back at once), then shared out by
/// `distributeHolderRewards` like the holders' fee share.
contract ChimiHook is BaseHook, IUnlockCallback, Ownable {
    using LPFeeLibrary for uint24;

    error OnlyLauncher();
    error OnlyLocker();
    error OnlyLockerLiquidity();
    error LiquidityLocked();
    error UnknownPool();
    error AlreadyRegistered();
    error BadConfig();
    error NotCreator();
    error NotKeeper();
    error FeeNotLowered();
    error ZeroAddress();
    error NothingToSpend();
    error TooLittleOut();
    error AntiSnipeAlreadyStarted();

    /// @notice Ceiling and starting value of the hook fee, in bps of the quote amount.
    uint16 public constant MAX_HOOK_FEE_BPS = 100;
    /// @notice Ceiling and starting value of the pool (LP) fee, in Uniswap pips (1_000_000 = 100%).
    uint24 public constant MAX_POOL_FEE = 10_000;
    /// @notice Largest share of every quote-side fee a launch may put toward buying back and burning its coin.
    uint16 public constant MAX_BURN_BPS = 1000;
    /// @notice Largest share of every quote-side fee a launch may give its holders: everything but the platform's 15%
    /// and the flywheel's 5%.
    uint16 public constant MAX_HOLDER_BPS = 8000;
    /// @notice Share of every quote-side fee that feeds the CHIMI flywheel.
    uint16 public constant FLYWHEEL_BPS = 500;
    /// @notice Longest anti-snipe fall.
    uint32 public constant MAX_ANTI_SNIPE = 30 minutes;
    /// @notice What the hook side of a buy (hook fee + anti-snipe extra) takes at the start of the fall.
    uint16 public constant SNIPE_START_BPS = 9900;
    uint16 internal constant BPS = 10_000;
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;

    uint8 internal constant ACTION_PAY = 0;
    uint8 internal constant ACTION_BUYBACK = 1;

    address public immutable launcher;
    address public immutable locker;
    /// @notice The wrapped ETH every pool here is quoted in.
    IWETH public immutable weth;
    /// @notice Platform fee recipient. Global and movable; never touches a launch's stamped split.
    address public treasury;
    /// @notice Where the flywheel's 5% goes: Chimi's burner. Global and movable, like the treasury.
    address public flywheel;
    /// @notice May run buybacks (with the owner, and each creator for their own coin).
    address public keeper;

    /// @notice Current fees. Owner may only lower them.
    uint16 public hookFeeBps = MAX_HOOK_FEE_BPS;
    uint24 public poolFee = MAX_POOL_FEE;

    struct LaunchConfig {
        address creator;
        uint16 creatorShareBps; // creator share of every quote-side fee, stamped at launch, immutable
        bool quoteIs0; // true when the quote (wrapped ETH) is currency0
        bool exists;
        uint16 burnBps; // share that buys back and burns the coin: 1000 (creator ticked "burn") or 0, stamped at launch
        uint16 holderBps; // share paid to the coin's holders in ETH: 0 (off) to 8000, picked by the creator, stamped
            // at launch
    }

    mapping(PoolId => LaunchConfig) public launchConfig;
    /// @notice Claimable creator fees per pool, in that pool's quote currency.
    mapping(PoolId => uint256) public creatorFees;
    /// @notice Claimable platform fees, in wrapped ETH.
    uint256 public protocolFees;
    /// @notice Quote waiting to be sent to each coin's holders (`distributeHolderRewards`).
    mapping(PoolId => uint256) public holderFees;
    /// @notice Quote sent to each coin's holders so far.
    mapping(PoolId => uint256) public holderRewardsSent;
    /// @notice Quote waiting to buy back and burn each coin.
    mapping(PoolId => uint256) public burnFees;
    /// @notice Coins burned so far by buybacks, per pool.
    mapping(PoolId => uint256) public coinBurned;
    /// @notice Quote waiting to be sent to the CHIMI flywheel (all pools share the wrapped ETH quote).
    uint256 public flywheelFees;
    /// @notice Quote sent to the flywheel so far.
    uint256 public flywheelSent;

    struct AntiSnipe {
        uint40 start; // 0 until the launcher starts it, right after the creator's first buy
        uint32 duration; // seconds; 0 = off
    }

    /// @notice Each launch's anti-snipe fall, fixed at launch.
    mapping(PoolId => AntiSnipe) public antiSnipe;
    /// @notice Anti-snipe fees held for each coin's holders until its fall ends.
    mapping(PoolId => uint256) public snipeFees;

    event AntiSnipeStarted(PoolId indexed poolId, uint40 start, uint32 duration);
    event SnipeFeeAccrued(PoolId indexed poolId, uint256 amount);
    event LaunchRegistered(
        PoolId indexed poolId,
        address indexed creator,
        uint16 creatorShareBps,
        uint16 burnBps,
        uint16 holderBps
    );
    /// @param source 0 = hook fee on a swap, 1 = pool fee collected by the locker
    event FeesAccrued(
        PoolId indexed poolId,
        uint8 source,
        uint256 fee,
        uint256 creatorCut,
        uint256 protocolCut,
        uint256 burnCut,
        uint256 flywheelCut,
        uint256 holderCut
    );
    event CreatorFeesClaimed(PoolId indexed poolId, address indexed to, uint256 amount);
    event ProtocolFeesClaimed(address indexed to, uint256 amount);
    /// @notice A creator's or the platform's share of wrapped ETH was unwrapped and paid to `to` as ETH.
    event PaidInEth(address indexed to, uint256 amount);
    event FlywheelSent(address indexed to, uint256 amount);
    event TreasuryChanged(address treasury);
    event FlywheelChanged(address flywheel);
    event KeeperChanged(address keeper);
    event HookFeeLowered(uint16 hookFeeBps);
    event PoolFeeLowered(uint24 poolFee);
    event CoinBurned(PoolId indexed poolId, address indexed by, uint256 quoteIn, uint256 tokensBurned);
    event HolderRewardsDistributed(PoolId indexed poolId, address indexed token, uint256 amount);

    constructor(
        IPoolManager poolManager_,
        address launcher_,
        address locker_,
        address treasury_,
        address flywheel_,
        address owner_
    ) BaseHook(poolManager_) Ownable(owner_) {
        if (launcher_ == address(0) || locker_ == address(0) || treasury_ == address(0) || flywheel_ == address(0)) {
            revert ZeroAddress();
        }
        launcher = launcher_;
        locker = locker_;
        weth = IWETH(IChimiLauncherQuote(launcher_).weth());
        treasury = treasury_;
        flywheel = flywheel_;
        keeper = owner_;
    }

    function getHookPermissions() public pure override returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
            beforeInitialize: true,
            afterInitialize: false,
            beforeAddLiquidity: true,
            afterAddLiquidity: false,
            beforeRemoveLiquidity: true,
            afterRemoveLiquidity: false,
            beforeSwap: true,
            afterSwap: true,
            beforeDonate: false,
            afterDonate: false,
            beforeSwapReturnDelta: true,
            afterSwapReturnDelta: true,
            afterAddLiquidityReturnDelta: false,
            afterRemoveLiquidityReturnDelta: false
        });
    }

    // ---------------------------------------------------------------- launch registration

    /// @notice Stamp a launch's fee config before its pool is initialized. Launcher only.
    function registerLaunch(
        PoolKey calldata key,
        address creator,
        uint16 creatorShareBps,
        uint16 burnBps,
        uint16 holderBps,
        uint32 antiSnipeDuration
    ) external {
        if (msg.sender != launcher) revert OnlyLauncher();
        PoolId id = key.toId();
        if (launchConfig[id].exists) revert AlreadyRegistered();
        if (
            creator == address(0) || burnBps > MAX_BURN_BPS || holderBps > MAX_HOLDER_BPS
                || uint256(creatorShareBps) + burnBps + holderBps + FLYWHEEL_BPS > BPS
                || key.fee != LPFeeLibrary.DYNAMIC_FEE_FLAG || address(key.hooks) != address(this)
                || antiSnipeDuration > MAX_ANTI_SNIPE
        ) {
            revert BadConfig();
        }
        // the launcher always pools a freshly deployed token against the wrapped ETH it was
        // configured with, so exactly one side is the quote
        launchConfig[id] = LaunchConfig({
            creator: creator,
            creatorShareBps: creatorShareBps,
            quoteIs0: Currency.unwrap(key.currency0) == address(weth),
            exists: true,
            burnBps: burnBps,
            holderBps: holderBps
        });
        if (antiSnipeDuration > 0) antiSnipe[id].duration = antiSnipeDuration;
        emit LaunchRegistered(id, creator, creatorShareBps, burnBps, holderBps);
    }

    /// @notice Start a launch's anti-snipe fall now. Launcher only, once, right after the creator's first buy.
    function startAntiSnipe(PoolKey calldata key) external {
        if (msg.sender != launcher) revert OnlyLauncher();
        PoolId id = key.toId();
        AntiSnipe storage a = antiSnipe[id];
        if (a.duration == 0) revert BadConfig();
        if (a.start != 0) revert AntiSnipeAlreadyStarted();
        a.start = uint40(block.timestamp);
        emit AntiSnipeStarted(id, a.start, a.duration);
    }

    /// @notice The anti-snipe extra a buy on `key` pays right now, in bps of what the buyer pays (0 when off or over).
    function snipeFeeBps(PoolKey calldata key) external view returns (uint256) {
        return _snipeBps(key.toId());
    }

    /// @notice True once a launch's anti-snipe fall is over (or it never had one).
    function snipeOver(PoolKey calldata key) public view returns (bool) {
        return _snipeOver(key.toId());
    }

    function _snipeBps(PoolId id) internal view returns (uint256) {
        AntiSnipe memory a = antiSnipe[id];
        if (a.start == 0) return 0;
        uint256 elapsed = block.timestamp - a.start;
        if (elapsed >= a.duration) return 0;
        return ((SNIPE_START_BPS - uint256(hookFeeBps)) * (a.duration - elapsed)) / a.duration;
    }

    function _snipeOver(PoolId id) internal view returns (bool) {
        AntiSnipe memory a = antiSnipe[id];
        return a.start == 0 || block.timestamp >= uint256(a.start) + a.duration;
    }

    // ---------------------------------------------------------------- hook callbacks

    /// @dev Only the launcher may initialize a pool on this hook, and only a registered one.
    function _beforeInitialize(address sender, PoolKey calldata key, uint160) internal view override returns (bytes4) {
        if (sender != launcher) revert OnlyLauncher();
        if (!launchConfig[key.toId()].exists) revert UnknownPool();
        return this.beforeInitialize.selector;
    }

    /// @dev Only the locker may add liquidity, so the remove-lock below covers every position.
    function _beforeAddLiquidity(address sender, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        internal
        view
        override
        returns (bytes4)
    {
        if (sender != locker) revert OnlyLockerLiquidity();
        return this.beforeAddLiquidity.selector;
    }

    /// @dev Launch liquidity is permanent. The locker may only "poke" its position with a zero delta, which
    /// collects the pool fee and moves no liquidity. Keyed on the locker so outside LPs (if ever allowed) are free.
    function _beforeRemoveLiquidity(
        address sender,
        PoolKey calldata,
        ModifyLiquidityParams calldata params,
        bytes calldata
    ) internal view override returns (bytes4) {
        if (sender == locker && params.liquidityDelta != 0) revert LiquidityLocked();
        return this.beforeRemoveLiquidity.selector;
    }

    /// @dev Sets this swap's pool fee, and takes the hook fee here when the quote is the specified currency
    /// (exact-in with quote input, or exact-out of quote).
    function _beforeSwap(address, PoolKey calldata key, SwapParams calldata params, bytes calldata)
        internal
        override
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        LaunchConfig storage cfg = launchConfig[key.toId()];
        if (!cfg.exists) revert UnknownPool();
        uint24 lpFee = poolFee | LPFeeLibrary.OVERRIDE_FEE_FLAG;
        bool exactIn = params.amountSpecified < 0;
        bool specifiedIsQuote = exactIn == (params.zeroForOne == cfg.quoteIs0);
        if (!specifiedIsQuote) return (this.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, lpFee);

        uint256 amount = exactIn ? uint256(-params.amountSpecified) : uint256(params.amountSpecified);
        uint256 fee = _accrueSwap(key, cfg, amount, params.zeroForOne == cfg.quoteIs0, false);
        return (this.beforeSwap.selector, toBeforeSwapDelta(int128(uint128(fee)), 0), lpFee);
    }

    /// @dev Takes the hook fee here when the quote is the unspecified currency
    /// (exact-in of token for quote, or exact-out of token paid in quote).
    function _afterSwap(address, PoolKey calldata key, SwapParams calldata params, BalanceDelta delta, bytes calldata)
        internal
        override
        returns (bytes4, int128)
    {
        LaunchConfig storage cfg = launchConfig[key.toId()];
        bool exactIn = params.amountSpecified < 0;
        bool unspecifiedIsQuote = exactIn == (params.zeroForOne != cfg.quoteIs0);
        if (!unspecifiedIsQuote) return (this.afterSwap.selector, 0);

        int128 quoteDelta = cfg.quoteIs0 ? delta.amount0() : delta.amount1();
        uint256 amount = quoteDelta < 0 ? uint256(uint128(-quoteDelta)) : uint256(uint128(quoteDelta));
        // here a buy is exact-out: the fee comes on top of what the pool took
        bool isBuy = params.zeroForOne == cfg.quoteIs0;
        uint256 fee = _accrueSwap(key, cfg, amount, isBuy, isBuy);
        return (this.afterSwap.selector, int128(uint128(fee)));
    }

    /// @dev Mints the hook fee (+ anti-snipe extra on buys) to this hook as ERC-6909 claims and books them.
    /// `isBuy` means the quote is the input side. `onTop` means the fee is added to `quoteAmount` (an exact-out buy)
    /// rather than taken from it; during the anti-snipe fall it is grossed up so the buyer pays the same share of
    /// what they spend either way.
    function _accrueSwap(PoolKey calldata key, LaunchConfig storage cfg, uint256 quoteAmount, bool isBuy, bool onTop)
        private
        returns (uint256 fee)
    {
        PoolId id = key.toId();
        uint256 snipeBps = isBuy ? _snipeBps(id) : 0;
        uint256 base = quoteAmount;
        if (snipeBps > 0 && onTop) base = (quoteAmount * BPS) / (BPS - hookFeeBps - snipeBps);
        uint256 hookFee = (base * hookFeeBps) / BPS;
        uint256 snipe = (base * snipeBps) / BPS;
        fee = hookFee + snipe;
        if (fee == 0) return 0;

        poolManager.mint(address(this), Currency.wrap(address(weth)).toId(), fee);
        if (hookFee > 0) _book(id, cfg, hookFee, 0);
        if (snipe > 0) {
            snipeFees[id] += snipe;
            emit SnipeFeeAccrued(id, snipe);
        }
    }

    /// @notice Book the quote side of a collected pool fee. Locker only; it has already minted the claims here.
    function accrueLpFee(PoolKey calldata key, uint256 quoteAmount) external {
        if (msg.sender != locker) revert OnlyLocker();
        PoolId id = key.toId();
        LaunchConfig storage cfg = launchConfig[id];
        if (!cfg.exists) revert UnknownPool();
        if (quoteAmount == 0) return;
        _book(id, cfg, quoteAmount, 1);
    }

    /// @dev Split `fee` creator / holders / burn / flywheel / platform (the remainder, so rounding never strands
    /// wei).
    function _book(PoolId id, LaunchConfig storage cfg, uint256 fee, uint8 source) private {
        uint256 burnCut = (fee * cfg.burnBps) / BPS;
        uint256 holderCut = (fee * cfg.holderBps) / BPS;
        uint256 flywheelCut = (fee * FLYWHEEL_BPS) / BPS;
        uint256 creatorCut = (fee * cfg.creatorShareBps) / BPS;
        uint256 protocolCut = fee - burnCut - holderCut - flywheelCut - creatorCut;
        creatorFees[id] += creatorCut;
        protocolFees += protocolCut;
        burnFees[id] += burnCut;
        holderFees[id] += holderCut;
        flywheelFees += flywheelCut;
        emit FeesAccrued(id, source, fee, creatorCut, protocolCut, burnCut, flywheelCut, holderCut);
    }

    // ---------------------------------------------------------------- claims

    /// @notice Pay out a launch's accrued creator fees. Callable by anyone; funds go to the creator.
    /// @dev The pool's own fees are swept in first (anyone may do that at the locker), so one claim pays everything
    /// the creator has earned. A sweep that fails never holds up what is already booked.
    function claimCreatorFees(PoolKey calldata key) external returns (uint256 amount) {
        PoolId id = key.toId();
        LaunchConfig storage cfg = launchConfig[id];
        if (!cfg.exists) revert UnknownPool();
        try IChimiLockerFees(locker).collectFees(key) {} catch {}
        amount = creatorFees[id];
        if (amount == 0) return 0;
        creatorFees[id] = 0;
        _payOut(cfg.creator, amount);
        emit CreatorFeesClaimed(id, cfg.creator, amount);
    }

    /// @notice Pay out accrued platform fees to the treasury. Callable by anyone.
    function claimProtocolFees() external returns (uint256 amount) {
        amount = protocolFees;
        if (amount == 0) return 0;
        protocolFees = 0;
        _payOut(treasury, amount);
        emit ProtocolFeesClaimed(treasury, amount);
    }

    /// @notice Send the flywheel's money to `flywheel` (Chimi's burner) as wrapped ETH. Callable by anyone.
    function sendFlywheel() external returns (uint256 amount) {
        amount = flywheelFees;
        if (amount == 0) return 0;
        flywheelFees = 0;
        flywheelSent += amount;
        poolManager.unlock(abi.encode(ACTION_PAY, abi.encode(flywheel, amount)));
        emit FlywheelSent(flywheel, amount);
    }

    /// @dev Pay a creator's or the platform's share, the way Chimi's lockers do (../contracts/src/MonLock.sol):
    ///  - a plain wallet (an address with no code) gets ETH, ready to spend. No code runs there, so the send is given
    ///    no gas of its own (only the 2,300 that comes with any payment);
    ///  - a contract gets wrapped ETH: it may only know how to handle the token. That includes a wallet that has
    ///    delegated to code (EIP-7702);
    ///  - if the push fails anyway, the share is paid as wrapped ETH, so no recipient can hold up a claim.
    function _payOut(address to, uint256 amount) private {
        if (to.code.length != 0) {
            poolManager.unlock(abi.encode(ACTION_PAY, abi.encode(to, amount)));
            return;
        }
        poolManager.unlock(abi.encode(ACTION_PAY, abi.encode(address(this), amount)));
        weth.withdraw(amount);
        (bool sent,) = payable(to).call{value: amount, gas: 0}("");
        if (sent) {
            emit PaidInEth(to, amount);
            return;
        }
        weth.deposit{value: amount}();
        weth.transfer(to, amount);
    }

    /// @notice Send a launch's holder rewards to its coin as ETH; the coin shares them among its holders by
    /// balance, and each holder claims from the coin. Callable by anyone (the keeper runs it daily). Anti-snipe fees
    /// go with them once the coin's fall is over.
    function distributeHolderRewards(PoolKey calldata key) external returns (uint256 amount) {
        PoolId id = key.toId();
        LaunchConfig storage cfg = launchConfig[id];
        if (!cfg.exists) revert UnknownPool();
        amount = holderFees[id];
        uint256 snipe = snipeFees[id];
        if (snipe > 0 && _snipeOver(id)) {
            amount += snipe;
            snipeFees[id] = 0;
        }
        if (amount == 0) return 0;
        holderFees[id] = 0;
        holderRewardsSent[id] += amount;
        address token = Currency.unwrap(cfg.quoteIs0 ? key.currency1 : key.currency0);
        // take the wrapped ETH out of the pool manager, unwrap it, and hand the coin ETH
        poolManager.unlock(abi.encode(ACTION_PAY, abi.encode(address(this), amount)));
        weth.withdraw(amount);
        IChimiRewardToken(token).depositRewards{value: amount}();
        emit HolderRewardsDistributed(id, token, amount);
    }

    /// @dev Unwrapping sends ETH here (WETH9 uses a 2300-gas transfer, so this must stay empty).
    receive() external payable {}

    // ---------------------------------------------------------------- burns

    /// @notice Spend a coin's burn money buying that coin, and burn what it buys. `amountIn` 0 = all of it.
    /// Keeper, owner, or the coin's creator; `minOut` guards the price (anyone else could sandwich it).
    function buybackAndBurn(PoolKey calldata key, uint256 amountIn, uint256 minOut) external returns (uint256 burned) {
        PoolId id = key.toId();
        LaunchConfig storage cfg = launchConfig[id];
        if (!cfg.exists) revert UnknownPool();
        if (msg.sender != keeper && msg.sender != owner() && msg.sender != cfg.creator) revert NotKeeper();
        uint256 available = burnFees[id];
        if (amountIn == 0) amountIn = available;
        if (amountIn == 0 || amountIn > available) revert NothingToSpend();
        burnFees[id] = available - amountIn;
        burned = _buyAndBurn(key, cfg.quoteIs0, amountIn, minOut);
        coinBurned[id] += burned;
        emit CoinBurned(id, msg.sender, amountIn, burned);
    }

    /// @dev Exact-in quote → token on `key`, paid from this hook's quote claims, tokens to 0x…dEaD.
    /// The hook is the swapper on its own pool, so v4 skips its callbacks: no hook fee, no anti-snipe, no pool fee
    /// override.
    function _buyAndBurn(PoolKey memory key, bool quoteIs0, uint256 amountIn, uint256 minOut)
        private
        returns (uint256 burned)
    {
        bytes memory out = poolManager.unlock(abi.encode(ACTION_BUYBACK, abi.encode(key, quoteIs0, amountIn)));
        burned = abi.decode(out, (uint256));
        if (burned < minOut) revert TooLittleOut();
    }

    function unlockCallback(bytes calldata data) external onlyPoolManager returns (bytes memory) {
        (uint8 action, bytes memory inner) = abi.decode(data, (uint8, bytes));
        if (action == ACTION_PAY) {
            (address to, uint256 amount) = abi.decode(inner, (address, uint256));
            Currency wrapped = Currency.wrap(address(weth));
            poolManager.burn(address(this), wrapped.toId(), amount);
            poolManager.take(wrapped, to, amount);
            return "";
        }
        (PoolKey memory key, bool quoteIs0, uint256 amountIn) = abi.decode(inner, (PoolKey, bool, uint256));
        bool zeroForOne = quoteIs0; // quote in, token out
        BalanceDelta delta = poolManager.swap(
            key,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -int256(amountIn),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );
        int128 quoteOwed = zeroForOne ? delta.amount0() : delta.amount1();
        int128 tokenOut = zeroForOne ? delta.amount1() : delta.amount0();
        Currency quote = zeroForOne ? key.currency0 : key.currency1;
        Currency token = zeroForOne ? key.currency1 : key.currency0;
        poolManager.burn(address(this), quote.toId(), uint256(uint128(-quoteOwed)));
        uint256 burned = uint256(uint128(tokenOut));
        if (burned > 0) poolManager.take(token, DEAD, burned);
        return abi.encode(burned);
    }

    // ---------------------------------------------------------------- owner

    /// @notice Lower the hook fee for every pool. Never up.
    function lowerHookFee(uint16 newBps) external onlyOwner {
        if (newBps >= hookFeeBps) revert FeeNotLowered();
        hookFeeBps = newBps;
        emit HookFeeLowered(newBps);
    }

    /// @notice Lower the pool (LP) fee for every pool, in pips. Never up.
    function lowerPoolFee(uint24 newFee) external onlyOwner {
        if (newFee >= poolFee) revert FeeNotLowered();
        poolFee = newFee;
        emit PoolFeeLowered(newFee);
    }

    function setTreasury(address treasury_) external onlyOwner {
        if (treasury_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        emit TreasuryChanged(treasury_);
    }

    function setFlywheel(address flywheel_) external onlyOwner {
        if (flywheel_ == address(0)) revert ZeroAddress();
        flywheel = flywheel_;
        emit FlywheelChanged(flywheel_);
    }

    function setKeeper(address keeper_) external onlyOwner {
        keeper = keeper_;
        emit KeeperChanged(keeper_);
    }
}

/// @dev The holder-rewards side of a coin launched here ({ChimiToken}).
interface IChimiRewardToken {
    function depositRewards() external payable;
}

/// @dev Narrow view of the launcher used at registration time.
interface IChimiLockerFees {
    function collectFees(PoolKey calldata key) external returns (uint256 quoteToHook, uint256 tokensBurned);
}

interface IChimiLauncherQuote {
    function weth() external view returns (address);
}
