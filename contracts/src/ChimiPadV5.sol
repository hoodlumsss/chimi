// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {InstantErc20QuoteFactoryProxyInit} from "./InstantErc20QuoteFactoryProxyInit.sol";
import {ILpLocker} from "./UniV3Interfaces.sol";
import {IBpsSourceV2, IChimiBurnerPad} from "./ChimiPadV2.sol";
import {IChimiCreatorLock} from "./ChimiPadV3.sol";
import {IChimiHolderRewardsPad} from "./ChimiPadV4.sol";

interface IChimiCoinCode {
    function plainInitCode(string calldata name, string calldata symbol, address pad) external pure returns (bytes memory);

    function initCode(
        string calldata name,
        string calldata symbol,
        address pad,
        address[] calldata system,
        uint32 antiSnipeSeconds
    ) external pure returns (bytes memory);
}

interface IChimiCoinLaunch {
    function finishLaunch(address pool) external;
}

/**
 * @title ChimiPadV5
 * @notice ChimiPadV4 (the fee choice, the creator's first-buy lock, rewards to holders) with two more things a
 *         creator sets at launch, both fixed for the life of the coin:
 *
 *         The holders' share. "Rewards to holders" was 10% of the coin's ETH trading fees or nothing; now the creator
 *         picks it, in basis points of the fees, from nothing up to their whole side. The platform's 15% and the CHIMI
 *         burn's 5% never move, so the creator's side is 80%: with "burn my coin" (10%) the holders can have up to
 *         70%, without it up to 80%, and the creator keeps what is left.
 *
 *         Anti-snipe. For a time the creator picks (up to 30 minutes), coins leaving the pool lose a share to the
 *         burn address: 99% as the launch ends, falling in a straight line to nothing. Sells are never touched, and
 *         the creator's first buy is made before the fall starts. See ChimiCoinV2.
 *
 *         A launch with a holders' share or anti-snipe makes a ChimiCoinV2; the others keep the plain coin. The pad
 *         has no room for the coins' code, so it reads the bytes from COIN_CODE and creates the coin itself, as
 *         always.
 *
 *         An upgrade of the live pad's implementation; like V2, V3 and V4 it adds no storage (the choices travel in
 *         transient storage), so the proxy's existing slots stay where they are. V3's and V4's launch functions are
 *         kept: V4's `holderRewards` box is a 10% share.
 */
contract ChimiPadV5 is InstantErc20QuoteFactoryProxyInit {
    /// @notice Everything a creator chooses. `lockCliff` + `lockVesting` of zero means the first buy isn't locked.
    struct Launch {
        string name;
        string symbol;
        /// 10% of the coin's ETH fees buy the coin back and burn it.
        bool burnOwnCoin;
        /// The holders' share of the coin's ETH fees, in basis points (0 = none; see `maxHolderRewardBps`).
        uint16 holderRewardBps;
        /// How long the anti-snipe fall lasts (0 = none, at most 30 minutes).
        uint32 antiSnipeSeconds;
        uint64 lockCliff;
        uint64 lockVesting;
    }

    /// @notice Creates each burning coin's CoinBurner.
    IChimiBurnerPad public immutable BURNER;
    /// @notice Where locked first buys are held.
    IChimiCreatorLock public immutable CREATOR_LOCK;
    /// @notice Creates each holder-rewards coin's CoinRewards.
    IChimiHolderRewardsPad public immutable HOLDER_REWARDS;
    /// @notice Gives the pad the creation code of the coins it makes.
    IChimiCoinCode public immutable COIN_CODE;

    /// @notice Longest first-buy lock, cliff plus vesting.
    uint64 public constant MAX_LOCK_DURATION = 4 * 365 days;
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;

    /// @dev Transient values for the launch in progress, set and cleared inside one call. The burn flag's slot is V2's.
    bytes32 private constant BURN_OWN_SLOT = keccak256("chimi.pad.v2.burnOwnCoin");
    bytes32 private constant HOLDERS_SLOT = keccak256("chimi.pad.v5.holderRewardBps");
    bytes32 private constant SNIPE_SLOT = keccak256("chimi.pad.v5.antiSnipeSeconds");

    event FeeChoice(address indexed token, bool burnsOwnCoin, address burner);
    event HolderRewardsChoice(address indexed token, address rewards, uint16 holderBps, uint16 burnBps);
    event AntiSnipeChoice(address indexed token, uint32 antiSnipeSeconds);
    event FirstBuyLocked(address indexed token, address indexed creator, uint256 lockId, uint256 amount, uint64 cliff, uint64 vesting);

    constructor(
        address quote_,
        uint8 quoteDecimals_,
        address weth_,
        address burner_,
        address creatorLock_,
        address holderRewards_,
        address coinCode_
    ) InstantErc20QuoteFactoryProxyInit(quote_, quoteDecimals_, weth_) {
        require(
            burner_ != address(0) && creatorLock_ != address(0) && holderRewards_ != address(0) && coinCode_ != address(0),
            "zero"
        );
        BURNER = IChimiBurnerPad(burner_);
        CREATOR_LOCK = IChimiCreatorLock(creatorLock_);
        HOLDER_REWARDS = IChimiHolderRewardsPad(holderRewards_);
        COIN_CODE = IChimiCoinCode(coinCode_);
    }

    // ─── launching ────────────────────────────────────────────────────────────────────────────────────────────

    /// @notice Launch a coin, with an optional first buy paid in native ETH (msg.value = creation fee + first buy).
    ///         With a lock, the first buy is held in the creator lock and `lockId` names it.
    function launchCoin(Launch calldata p) external payable nonReentrant returns (address token, uint256 lockId) {
        return _launch(p.name, p.symbol, p.burnOwnCoin, p.holderRewardBps, p.antiSnipeSeconds, p.lockCliff, p.lockVesting);
    }

    /// @notice V3's launch, without holder rewards.
    function createTokenWithEth(string calldata name, string calldata symbol, bool burnOwnCoin)
        external
        payable
        nonReentrant
        returns (address token)
    {
        (token,) = _launch(name, symbol, burnOwnCoin, 0, 0, 0, 0);
    }

    /// @notice V3's locked launch, without holder rewards.
    function createTokenWithEthLocked(
        string calldata name,
        string calldata symbol,
        bool burnOwnCoin,
        uint64 lockCliff,
        uint64 lockVesting
    ) external payable nonReentrant returns (address token, uint256 lockId) {
        require(uint256(lockCliff) + lockVesting > 0, "no lock");
        return _launch(name, symbol, burnOwnCoin, 0, 0, lockCliff, lockVesting);
    }

    /// @notice V4's launch: `holderRewards` is a 10% share for the holders.
    function launch(string calldata name, string calldata symbol, bool burnOwnCoin, bool holderRewards)
        external
        payable
        nonReentrant
        returns (address token)
    {
        (token,) = _launch(name, symbol, burnOwnCoin, holderRewards ? _choiceBps() : 0, 0, 0, 0);
    }

    /// @notice V4's locked launch: `holderRewards` is a 10% share for the holders.
    function launchLocked(
        string calldata name,
        string calldata symbol,
        bool burnOwnCoin,
        bool holderRewards,
        uint64 lockCliff,
        uint64 lockVesting
    ) external payable nonReentrant returns (address token, uint256 lockId) {
        require(uint256(lockCliff) + lockVesting > 0, "no lock");
        return _launch(name, symbol, burnOwnCoin, holderRewards ? _choiceBps() : 0, 0, lockCliff, lockVesting);
    }

    /// @notice The most a creator can give holders, in basis points of the coin's ETH fees: their whole side, less
    ///         the coin's own burn when that is on.
    function maxHolderRewardBps(bool burnOwnCoin) public view returns (uint16) {
        IBpsSourceV2 src = IBpsSourceV2(bpsSource);
        return src.lpCreatorBps() + (burnOwnCoin ? 0 : src.lpBackingBps());
    }

    /// @notice A coin's burner (zero if it doesn't burn itself).
    function burnerOf(address token) external view returns (address) {
        return BURNER.burnerOf(token);
    }

    /// @dev One launch: the coin, its pool and lock, the creator's first buy (to them, or into the creator lock),
    ///      then the coin is told its pool, which also starts its anti-snipe fall.
    function _launch(
        string calldata name,
        string calldata symbol,
        bool burnOwnCoin,
        uint16 holderBps,
        uint32 antiSnipeSeconds,
        uint64 lockCliff,
        uint64 lockVesting
    ) private returns (address token, uint256 lockId) {
        require(positionManager != address(0) && lpLocker != address(0) && bpsSource != address(0), "unwired");
        uint256 lockFor = uint256(lockCliff) + lockVesting;
        require(lockFor <= MAX_LOCK_DURATION, "lock too long");
        if (lockFor > 0) require(CREATOR_LOCK.pad() == address(this), "lock pad");
        uint256 feeDue = creationFeeDue(msg.sender);
        require(msg.value >= feeDue, "fee");
        uint256 firstBuyEthWei = msg.value - feeDue;

        _set(BURN_OWN_SLOT, burnOwnCoin ? 1 : 0);
        _set(HOLDERS_SLOT, holderBps);
        _set(SNIPE_SLOT, antiSnipeSeconds);
        token = _createCore(name, symbol, feeDue, msg.sender);
        _set(BURN_OWN_SLOT, 0);
        _set(HOLDERS_SLOT, 0);
        _set(SNIPE_SLOT, 0);

        uint256 tokensOut;
        if (firstBuyEthWei > 0) {
            require(swapRouter != address(0), "no router");
            uint256 quoteBought;
            (quoteBought, tokensOut) =
                _buyTokenWithEth(token, firstBuyEthWei, lockFor > 0 ? address(CREATOR_LOCK) : msg.sender);
            // The buyer is the creator either way; a locked buy just lands in the lock.
            emit InstantQuoteFirstBuyEth(token, msg.sender, firstBuyEthWei, quoteBought, tokensOut);
            emit InstantQuoteFirstBuy(token, msg.sender, quoteBought, tokensOut);
        }
        if (lockFor > 0) {
            require(tokensOut > 0, "no first buy");
            lockId = CREATOR_LOCK.lock(token, msg.sender, tokensOut, lockCliff, lockVesting);
            emit FirstBuyLocked(token, msg.sender, lockId, tokensOut, lockCliff, lockVesting);
        }
        if (holderBps > 0 || antiSnipeSeconds > 0) {
            // After the first buy, so the creator's own buy is never cut.
            IChimiCoinLaunch(token).finishLaunch(pools[token].uniPool);
            if (antiSnipeSeconds > 0) emit AntiSnipeChoice(token, antiSnipeSeconds);
        }
    }

    // ─── what the choices change ──────────────────────────────────────────────────────────────────────────────

    /// @dev A launch with a holders' share or anti-snipe makes a ChimiCoinV2, which leaves the pad, the burn address,
    ///      the locker and the creator lock out of rewards and of the fall from the start (the pool follows when the
    ///      launch finishes). Other launches keep the plain coin.
    function _initCode(string calldata name, string calldata symbol, address /* creator */)
        internal
        view
        override
        returns (bytes memory)
    {
        uint32 antiSnipeSeconds = uint32(_get(SNIPE_SLOT));
        if (_get(HOLDERS_SLOT) == 0 && antiSnipeSeconds == 0) return COIN_CODE.plainInitCode(name, symbol, address(this));
        address[] memory system = new address[](2);
        system[0] = lpLocker;
        system[1] = address(CREATOR_LOCK);
        return COIN_CODE.initCode(name, symbol, address(this), system, antiSnipeSeconds);
    }

    function _stampLock(address token, uint256 positionId, address creator) internal override {
        bool burnOwn = _get(BURN_OWN_SLOT) != 0;
        uint16 holderBps = uint16(_get(HOLDERS_SLOT));
        if (!burnOwn && holderBps == 0) {
            super._stampLock(token, positionId, creator);
            emit FeeChoice(token, false, address(0));
            return;
        }
        IBpsSourceV2 src = IBpsSourceV2(bpsSource);
        // The burn's share (10%), CHIMI's 5% and the creator's 70% beside one 10% choice, from the settings V3 used.
        uint16 choiceBps = src.lpBackingBps();
        uint16 creatorBps = src.lpCreatorBps();
        // Guards against launching before the settings are in place.
        require(choiceBps > 0 && creatorBps > choiceBps, "choice bps unset");
        uint16 burnBps = burnOwn ? choiceBps : 0;
        // The creator's side is theirs to divide: the burn and the holders take from it, never from anyone else.
        require(uint256(holderBps) + burnBps <= uint256(creatorBps) + choiceBps, "holder share");
        uint16 legBps = holderBps + burnBps;

        address burner;
        if (burnOwn) burner = BURNER.createCoinBurner(token, swapRouter, poolFee);
        address leg = burner;
        if (holderBps > 0) {
            // The coin's CoinRewards takes the whole leg and passes the burn its part of it. That part is kept to
            // the nearest basis point of the leg, so the burn gets its 10% of the fees to within 0.004% either way,
            // and the holders the rest of the leg.
            leg = HOLDER_REWARDS.createCoinRewards(token, burner, uint16((uint256(burnBps) * 10_000 + legBps / 2) / legBps));
            emit HolderRewardsChoice(token, leg, holderBps, burnBps);
        }
        ILpLocker(lpLocker)
            .lockPositionWithSplitLaunch(
                positionId, token, address(QUOTE), leg, legBps, stakingPool, src.lpStakerBps(), creator, creatorBps + choiceBps - legBps
            );
        emit FeeChoice(token, burnOwn, burner);
    }

    function _choiceBps() private view returns (uint16) {
        return IBpsSourceV2(bpsSource).lpBackingBps();
    }

    function _set(bytes32 slot, uint256 value) private {
        assembly {
            tstore(slot, value)
        }
    }

    function _get(bytes32 slot) private view returns (uint256 value) {
        assembly {
            value := tload(slot)
        }
    }
}
