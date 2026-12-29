// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {LaunchMath} from "./libraries/LaunchMath.sol";
import {ChimiLocker} from "./ChimiLocker.sol";
import {ChimiFirstBuyLock} from "./ChimiFirstBuyLock.sol";
import {ChimiHook} from "./ChimiHook.sol";
import {IWETH} from "./interfaces/IWETH.sol";
import {IChimiLaunchToken, IChimiRouter, IChimiTokenFactory} from "./interfaces/IChimi.sol";

/// @notice One-transaction fair launches on Uniswap v4: deploy a coin, open a pool against wrapped ETH, lock the
/// whole supply single-sided in the ChimiLocker for good, optional creator first buy, then start the launch window
/// and the anti-snipe fall. No bonding curve, no graduation.
/// @dev Chimi's first pad (../contracts) launches on Chimi's own Uniswap v3; this one launches on v4 so the fees
/// and the anti-snipe can live in a hook (ChimiHook). Coins from the first pad stay where they are.
/// The creator can lock their first buy in the ChimiFirstBuyLock as part of the launch (a cliff, then optional
/// linear vesting). The first buy has no size cap.
/// Optional anti-snipe (`antiSnipeSeconds`): for that long after the launch, buys pay a fee that starts at 99% and
/// falls in a straight line to the normal fee; the extra goes to the coin's holders. The creator's first buy is made
/// before it starts, so it never pays it. See ChimiHook.
/// @dev Owner setters only shape FUTURE launches; nothing here can touch an existing launch.
contract ChimiLauncher is Ownable {
    error ModulesNotSet();
    error ModulesAlreadySet();
    error CreationFeeNotPaid();
    error BadParams();
    error McapOutOfRange();
    error UnknownToken();
    error FeeTransferFailed();
    error ZeroAddress();
    error LockTooLong();
    error HolderShareTooHigh();

    uint256 public constant SUPPLY = 1_000_000_000e18;
    int24 public constant TICK_SPACING = 200;
    uint256 public constant MAX_CREATION_FEE = 1 ether;
    uint256 public constant MIN_START_MCAP = 1 ether;
    uint256 public constant MAX_START_MCAP = 100_000 ether;
    uint64 public constant MAX_WINDOW_DURATION = 30 minutes;
    uint16 internal constant BPS = 10_000;
    /// @notice Longest first-buy lock, cliff plus vesting.
    uint64 public constant MAX_LOCK_DURATION = 4 * 365 days;

    IPoolManager public immutable poolManager;
    IWETH public immutable weth;
    ChimiLocker public immutable locker;
    ChimiFirstBuyLock public immutable creatorLock;

    // set once, before the first launch
    ChimiHook public hook;
    IChimiTokenFactory public factory;
    IChimiRouter public router;

    // defaults stamped into future launches
    uint256 public creationFee = 0;
    /// @notice Split of every ETH fee (hook fee + collected pool fee). 15% is the platform's and 5% the flywheel's;
    /// the other 80% is the creator's to divide at launch: "burn my coin" (10% buys back and burns the coin, on by
    /// default) and "rewards to holders" (a share the creator picks, shared in ETH among the coin's holders; 10% by
    /// default, anything up to all that is left after the burn). The creator keeps the rest. As the form starts =
    /// 60 creator / 10 holders / 10 burn / 15 platform / 5 flywheel. Fixed for the life of the coin.
    uint16 public constant BASE_CREATOR_SHARE_BPS = 8000;
    uint16 public constant COIN_BURN_BPS = 1000;
    /// @notice The holders' share the launch form starts with. A launch may pick any share from 0 to
    /// `maxHolderRewardBps`.
    uint16 public constant HOLDER_REWARD_BPS = 1000;
    /// @notice The creator's share as the launch form starts (burn on, holders at the default).
    uint16 public constant defaultCreatorShareBps = BASE_CREATOR_SHARE_BPS - COIN_BURN_BPS - HOLDER_REWARD_BPS;
    uint64 public windowDuration = 60;
    uint16 public windowMaxWalletBps = 100;

    struct Launch {
        address token;
        address creator;
        uint64 createdAt;
        uint16 creatorShareBps;
        uint256 startMcapWei;
        PoolKey key;
        string metadataURI;
    }

    address[] public tokens;
    mapping(address => Launch) internal _launches;

    struct CreateParams {
        string name;
        string symbol;
        string metadataURI;
        uint256 startMcapWei;
        /// first-buy lock: seconds before anything unlocks, then seconds of linear release; both 0 = not locked
        uint64 lockCliff;
        uint64 lockVesting;
        /// true = 10% of every ETH fee buys back and burns this coin; false = the creator takes that 10%
        bool burnOwnCoin;
        /// share of every ETH fee paid to the coin's holders in ETH, in bps: 0 = off, at most
        /// `maxHolderRewardBps(burnOwnCoin)`. It comes out of the creator's share.
        uint16 holderRewardBps;
        /// anti-snipe: seconds over which buys fall from a 99% fee to the normal fee; 0 = off, at most 30 minutes
        uint32 antiSnipeSeconds;
    }

    event ModulesSet(address hook, address factory, address router);
    event TokenLaunched(
        address indexed token,
        address indexed creator,
        PoolId indexed poolId,
        uint256 startMcapWei,
        uint16 creatorShareBps,
        uint16 burnBps,
        uint16 holderBps,
        uint32 antiSnipeSeconds,
        uint256 firstBuyEth,
        uint256 firstBuyTokens,
        string metadataURI
    );
    event DefaultsChanged(
        uint256 creationFee, uint16 defaultCreatorShareBps, uint64 windowDuration, uint16 windowMaxWalletBps
    );

    constructor(IPoolManager poolManager_, IWETH weth_, address owner_) Ownable(owner_) {
        if (address(poolManager_) == address(0) || address(weth_) == address(0)) revert ZeroAddress();
        poolManager = poolManager_;
        weth = weth_;
        locker = new ChimiLocker(poolManager_);
        creatorLock = new ChimiFirstBuyLock();
    }

    /// @notice Wire the hook, token factory, and router. One-shot; they act as immutables that
    /// could not be constructor args because the hook address is CREATE2-mined against this one.
    function setModules(ChimiHook hook_, IChimiTokenFactory factory_, IChimiRouter router_) external onlyOwner {
        if (address(hook) != address(0)) revert ModulesAlreadySet();
        if (address(hook_) == address(0) || address(factory_) == address(0) || address(router_) == address(0)) {
            revert ZeroAddress();
        }
        hook = hook_;
        factory = factory_;
        router = router_;
        emit ModulesSet(address(hook_), address(factory_), address(router_));
    }

    // ---------------------------------------------------------------- launch

    /// @notice Launch a coin. `msg.value` = creation fee + optional first buy, in ETH.
    function create(CreateParams calldata p) external payable returns (address token) {
        if (address(hook) == address(0)) revert ModulesNotSet();
        if (bytes(p.name).length == 0 || bytes(p.symbol).length == 0) revert BadParams();
        if (p.holderRewardBps > maxHolderRewardBps(p.burnOwnCoin)) revert HolderShareTooHigh();
        if (p.startMcapWei < MIN_START_MCAP || p.startMcapWei > MAX_START_MCAP) revert McapOutOfRange();
        if (uint256(p.lockCliff) + p.lockVesting > MAX_LOCK_DURATION) revert LockTooLong();
        uint256 fee = creationFee;
        if (msg.value < fee) revert CreationFeeNotPaid();
        uint256 firstBuyEth = msg.value - fee;

        // deploy the token at a predictable address (quoteLaunch previews depend on it)
        (bytes32 salt, address[] memory exempt) = _tokenSeed(msg.sender);
        token = factory.deployToken(salt, p.name, p.symbol, address(this), address(this), SUPPLY, exempt);

        // pool key, start price, and the single-sided position
        bool tokenIs0 = token < address(weth);
        (uint160 sqrtPriceX96, int24 startTick) = LaunchMath.startState(p.startMcapWei, SUPPLY, tokenIs0, TICK_SPACING);
        (int24 tickLower, int24 tickUpper, uint128 liquidity) =
            LaunchMath.launchPosition(sqrtPriceX96, startTick, tokenIs0, TICK_SPACING, SUPPLY);
        PoolKey memory key = tokenIs0
            ? PoolKey(
                Currency.wrap(token),
                Currency.wrap(address(weth)),
                LPFeeLibrary.DYNAMIC_FEE_FLAG,
                TICK_SPACING,
                IHooks(address(hook))
            )
            : PoolKey(
                Currency.wrap(address(weth)),
                Currency.wrap(token),
                LPFeeLibrary.DYNAMIC_FEE_FLAG,
                TICK_SPACING,
                IHooks(address(hook))
            );

        uint16 burnBps = p.burnOwnCoin ? COIN_BURN_BPS : 0;
        uint16 holderBps = p.holderRewardBps;
        uint16 creatorShareBps = BASE_CREATOR_SHARE_BPS - burnBps - holderBps;
        hook.registerLaunch(key, msg.sender, creatorShareBps, burnBps, holderBps, p.antiSnipeSeconds);
        poolManager.initialize(key, sqrtPriceX96);

        // lock the whole supply; rounding dust (sub-wei scale) stays in the locker forever
        IChimiLaunchToken(token).transfer(address(locker), SUPPLY);
        locker.lockLaunchLiquidity(key, tickLower, tickUpper, liquidity);

        // register before the first buy: the router resolves the pool key through this registry
        tokens.push(token);
        _launches[token] = Launch({
            token: token,
            creator: msg.sender,
            createdAt: uint64(block.timestamp),
            creatorShareBps: creatorShareBps,
            startMcapWei: p.startMcapWei,
            key: key,
            metadataURI: p.metadataURI
        });

        // creation fee straight to the protocol treasury
        if (fee > 0) {
            (bool ok,) = hook.treasury().call{value: fee}("");
            if (!ok) revert FeeTransferFailed();
        }

        // optional creator first buy, any size — before the window and the anti-snipe fee start, so it is exempt from
        // both. A locked one goes straight into the creator lock: the creator never holds it unlocked.
        uint256 firstBuyTokens;
        if (firstBuyEth > 0) {
            bool locked = p.lockCliff > 0 || p.lockVesting > 0;
            address to = locked ? address(creatorLock) : msg.sender;
            firstBuyTokens = router.buyExactIn{value: firstBuyEth}(token, 0, to, block.timestamp);
            if (locked) creatorLock.lock(token, msg.sender, firstBuyTokens, p.lockCliff, p.lockVesting);
        }
        IChimiLaunchToken(token).startLaunchWindow(windowDuration, windowMaxWalletBps);
        if (p.antiSnipeSeconds > 0) hook.startAntiSnipe(key);
        emit TokenLaunched(
            token,
            msg.sender,
            key.toId(),
            p.startMcapWei,
            creatorShareBps,
            burnBps,
            holderBps,
            p.antiSnipeSeconds,
            firstBuyEth,
            firstBuyTokens,
            p.metadataURI
        );
    }

    /// @notice On-chain preview of `create` for a given creator: predicted token address, start
    /// price, and the tokens a first buy of `firstBuyEth` would receive (after the hook fee, then the pool fee).
    function quoteLaunch(CreateParams calldata p, address creator, uint256 firstBuyEth)
        external
        view
        returns (address predictedToken, uint160 sqrtPriceX96, int24 startTick, uint256 firstBuyTokens)
    {
        if (address(hook) == address(0)) revert ModulesNotSet();
        if (p.startMcapWei < MIN_START_MCAP || p.startMcapWei > MAX_START_MCAP) revert McapOutOfRange();
        (bytes32 salt, address[] memory exempt) = _tokenSeed(creator);
        predictedToken = factory.predictToken(salt, p.name, p.symbol, address(this), address(this), SUPPLY, exempt);
        bool tokenIs0 = predictedToken < address(weth);
        (sqrtPriceX96, startTick) = LaunchMath.startState(p.startMcapWei, SUPPLY, tokenIs0, TICK_SPACING);
        if (firstBuyEth > 0) {
            (,, uint128 liquidity) = LaunchMath.launchPosition(sqrtPriceX96, startTick, tokenIs0, TICK_SPACING, SUPPLY);
            uint256 quoteIn = (firstBuyEth * (BPS - hook.hookFeeBps())) / BPS;
            quoteIn = (quoteIn * (LPFeeLibrary.MAX_LP_FEE - hook.poolFee())) / LPFeeLibrary.MAX_LP_FEE;
            (firstBuyTokens,) = LaunchMath.previewBuy(sqrtPriceX96, liquidity, quoteIn, tokenIs0);
        }
    }

    function _tokenSeed(address creator) internal view returns (bytes32 salt, address[] memory exempt) {
        salt = keccak256(abi.encodePacked(creator, tokens.length));
        exempt = new address[](6);
        exempt[0] = address(poolManager);
        exempt[1] = address(locker);
        exempt[2] = address(hook);
        exempt[3] = address(this);
        exempt[4] = 0x000000000000000000000000000000000000dEaD;
        exempt[5] = address(creatorLock);
    }

    // ---------------------------------------------------------------- views

    /// @notice The largest share of every ETH fee a launch may give its holders: all of the creator's side, less
    /// the 10% burn when "burn my coin" is on (70% with it, 80% without). At the top the creator keeps nothing.
    function maxHolderRewardBps(bool burnOwnCoin) public pure returns (uint16) {
        return BASE_CREATOR_SHARE_BPS - (burnOwnCoin ? COIN_BURN_BPS : 0);
    }

    function launchCount() external view returns (uint256) {
        return tokens.length;
    }

    /// @notice Launches newest-first. `offset` 0 is the latest launch.
    function tokensPage(uint256 offset, uint256 count) external view returns (Launch[] memory page) {
        uint256 n = tokens.length;
        if (offset >= n) return new Launch[](0);
        uint256 available = n - offset;
        if (count > available) count = available;
        page = new Launch[](count);
        for (uint256 i; i < count; ++i) {
            page[i] = _launches[tokens[n - 1 - offset - i]];
        }
    }

    function getLaunch(address token) external view returns (Launch memory l) {
        l = _launches[token];
        if (l.token == address(0)) revert UnknownToken();
    }

    function poolKeyOf(address token) external view returns (PoolKey memory) {
        Launch storage l = _launches[token];
        if (l.token == address(0)) revert UnknownToken();
        return l.key;
    }

    /// @notice The v4 pool id of a launched coin: what the hook's per-coin numbers are keyed by.
    function poolIdOf(address token) external view returns (PoolId) {
        Launch storage l = _launches[token];
        if (l.token == address(0)) revert UnknownToken();
        return l.key.toId();
    }

    /// @notice Current pool state for a launched token (price as the pool's sqrtPriceX96).
    function slot0Of(address token) external view returns (uint160 sqrtPriceX96, int24 tick) {
        Launch storage l = _launches[token];
        if (l.token == address(0)) revert UnknownToken();
        (sqrtPriceX96, tick,,) = StateLibrary.getSlot0(poolManager, l.key.toId());
    }

    /// @notice What a launched coin's pool holds right now: its ETH side and its coin side. The pool's only liquidity
    /// is the locked launch position (the hook lets nobody else add any), so this is that position's two amounts.
    /// Fees the pool has earned and not yet swept are not in it.
    function reservesOf(address token) external view returns (uint256 ethInPool, uint256 tokensInPool) {
        Launch storage l = _launches[token];
        if (l.token == address(0)) revert UnknownToken();
        PoolId id = l.key.toId();
        (uint160 sqrtPriceX96,,,) = StateLibrary.getSlot0(poolManager, id);
        (int24 lower, int24 upper,) = locker.positions(id);
        (uint128 liquidity,,) = StateLibrary.getPositionInfo(poolManager, id, address(locker), lower, upper, bytes32(0));
        uint160 low = TickMath.getSqrtPriceAtTick(lower);
        uint160 high = TickMath.getSqrtPriceAtTick(upper);
        uint160 at = sqrtPriceX96 < low ? low : sqrtPriceX96 > high ? high : sqrtPriceX96;
        uint256 amount0 = SqrtPriceMath.getAmount0Delta(at, high, liquidity, false);
        uint256 amount1 = SqrtPriceMath.getAmount1Delta(low, at, liquidity, false);
        (ethInPool, tokensInPool) = Currency.unwrap(l.key.currency0) == token ? (amount1, amount0) : (amount0, amount1);
    }

    /// @notice The liquidity of a launched coin's locked position (Uniswap's own figure): what the pool can never
    /// lose, whatever others add beside it. A keeper sizes a buy against it, so the buy moves the price no further
    /// than it means to.
    function liquidityOf(address token) external view returns (uint128 liquidity) {
        Launch storage l = _launches[token];
        if (l.token == address(0)) revert UnknownToken();
        PoolId id = l.key.toId();
        (int24 lower, int24 upper,) = locker.positions(id);
        (liquidity,,) = StateLibrary.getPositionInfo(poolManager, id, address(locker), lower, upper, bytes32(0));
    }

    // ---------------------------------------------------------------- owner defaults (future launches only)

    function setCreationFee(uint256 fee) external onlyOwner {
        if (fee > MAX_CREATION_FEE) revert BadParams();
        creationFee = fee;
        _emitDefaults();
    }

    /// @notice Launch-window defaults: 0–30 minutes, wallet cap 0.1%–10% of supply.
    function setWindow(uint64 duration, uint16 maxWalletBps) external onlyOwner {
        if (duration > MAX_WINDOW_DURATION) revert BadParams();
        if (maxWalletBps < 10 || maxWalletBps > 1000) revert BadParams();
        windowDuration = duration;
        windowMaxWalletBps = maxWalletBps;
        _emitDefaults();
    }

    function _emitDefaults() private {
        emit DefaultsChanged(creationFee, defaultCreatorShareBps, windowDuration, windowMaxWalletBps);
    }
}
