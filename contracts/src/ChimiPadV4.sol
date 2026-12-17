// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {InstantErc20QuoteFactoryProxyInit} from "./InstantErc20QuoteFactoryProxyInit.sol";
import {ILpLocker} from "./UniV3Interfaces.sol";
import {IBpsSourceV2, IChimiBurnerPad} from "./ChimiPadV2.sol";
import {IChimiCreatorLock} from "./ChimiPadV3.sol";
import {ChimiCoin} from "./ChimiCoin.sol";

interface IChimiHolderRewardsPad {
    function createCoinRewards(address coin, address burner, uint16 burnBps) external returns (address rewards);
    function rewardsOf(address coin) external view returns (address);
}

/**
 * @title ChimiPadV4
 * @notice ChimiPadV3 (the fee choice and the creator's first-buy lock) plus a second choice at launch: "Rewards to
 *         holders". A coin launched with it is a ChimiCoin, and 10% of its ETH trading fees are shared among the
 *         people holding it, by how much they hold, paid in ETH. Unticked, that 10% stays with the creator. The two
 *         choices are independent; with both, the ETH fees split 60% creator, 10% holders, 10% the coin's own burn,
 *         5% CHIMI burn, 15% platform. Every choice is fixed for the life of the coin.
 *
 *         The locker has one leg for this (the "backing" leg, which the burn alone used before): it goes to the
 *         coin's CoinRewards, which hands the holders their part and, when the coin also burns itself, passes the
 *         burn's part to the coin's CoinBurner, so the burn runs exactly as it does for V3 coins.
 *
 *         An upgrade of the live pad's implementation; like V2 and V3 it adds no storage (the choices travel in
 *         transient storage), so the proxy's existing slots stay where they are.
 *
 *         `createTokenWithEth` and `createTokenWithEthLocked` are V3's, without holder rewards.
 *         `launch` and `launchLocked` take both choices.
 */
contract ChimiPadV4 is InstantErc20QuoteFactoryProxyInit {
    /// @notice Creates each burning coin's CoinBurner.
    IChimiBurnerPad public immutable BURNER;
    /// @notice Where locked first buys are held.
    IChimiCreatorLock public immutable CREATOR_LOCK;
    /// @notice Creates each holder-rewards coin's CoinRewards.
    IChimiHolderRewardsPad public immutable HOLDER_REWARDS;

    /// @notice Longest first-buy lock, cliff plus vesting.
    uint64 public constant MAX_LOCK_DURATION = 4 * 365 days;
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;

    /// @dev Transient flags for the launch in progress, set and cleared inside one call. The burn flag's slot is V2's.
    bytes32 private constant BURN_OWN_SLOT = keccak256("chimi.pad.v2.burnOwnCoin");
    bytes32 private constant HOLDERS_SLOT = keccak256("chimi.pad.v4.holderRewards");

    event FeeChoice(address indexed token, bool burnsOwnCoin, address burner);
    event HolderRewardsChoice(address indexed token, address rewards, uint16 holderBps, uint16 burnBps);
    event FirstBuyLocked(address indexed token, address indexed creator, uint256 lockId, uint256 amount, uint64 cliff, uint64 vesting);

    constructor(
        address quote_,
        uint8 quoteDecimals_,
        address weth_,
        address burner_,
        address creatorLock_,
        address holderRewards_
    ) InstantErc20QuoteFactoryProxyInit(quote_, quoteDecimals_, weth_) {
        require(burner_ != address(0), "burner");
        require(creatorLock_ != address(0), "creator lock");
        require(holderRewards_ != address(0), "holder rewards");
        BURNER = IChimiBurnerPad(burner_);
        CREATOR_LOCK = IChimiCreatorLock(creatorLock_);
        HOLDER_REWARDS = IChimiHolderRewardsPad(holderRewards_);
    }

    // ─── launching ────────────────────────────────────────────────────────────────────────────────────────────

    /// @notice V3's launch (msg.value = creation fee + first buy), without holder rewards.
    function createTokenWithEth(string calldata name, string calldata symbol, bool burnOwnCoin)
        external
        payable
        nonReentrant
        returns (address token)
    {
        (token,) = _launch(name, symbol, burnOwnCoin, false, msg.sender);
    }

    /// @notice V3's locked launch, without holder rewards.
    function createTokenWithEthLocked(
        string calldata name,
        string calldata symbol,
        bool burnOwnCoin,
        uint64 lockCliff,
        uint64 lockVesting
    ) external payable nonReentrant returns (address token, uint256 lockId) {
        return _launchLocked(name, symbol, burnOwnCoin, false, lockCliff, lockVesting);
    }

    /**
     * @notice Launch a coin, with an optional first buy paid in native ETH (msg.value = creation fee + first buy).
     * @param burnOwnCoin 10% of the coin's ETH fees buy the coin back and burn it.
     * @param holderRewards 10% of the coin's ETH fees are shared among its holders, in ETH.
     *        Each choice left out gives its 10% to the creator instead.
     */
    function launch(string calldata name, string calldata symbol, bool burnOwnCoin, bool holderRewards)
        external
        payable
        nonReentrant
        returns (address token)
    {
        (token,) = _launch(name, symbol, burnOwnCoin, holderRewards, msg.sender);
    }

    /// @notice `launch` with the first buy locked for the creator (msg.value = creation fee + first buy).
    function launchLocked(
        string calldata name,
        string calldata symbol,
        bool burnOwnCoin,
        bool holderRewards,
        uint64 lockCliff,
        uint64 lockVesting
    ) external payable nonReentrant returns (address token, uint256 lockId) {
        return _launchLocked(name, symbol, burnOwnCoin, holderRewards, lockCliff, lockVesting);
    }

    /// @notice A coin's burner (zero if it doesn't burn itself).
    function burnerOf(address token) external view returns (address) {
        return BURNER.burnerOf(token);
    }

    function _launchLocked(
        string calldata name,
        string calldata symbol,
        bool burnOwnCoin,
        bool holderRewards,
        uint64 lockCliff,
        uint64 lockVesting
    ) private returns (address token, uint256 lockId) {
        require(uint256(lockCliff) + lockVesting > 0, "no lock");
        require(uint256(lockCliff) + lockVesting <= MAX_LOCK_DURATION, "lock too long");
        require(CREATOR_LOCK.pad() == address(this), "lock pad");
        uint256 tokensOut;
        (token, tokensOut) = _launch(name, symbol, burnOwnCoin, holderRewards, address(CREATOR_LOCK));
        require(tokensOut > 0, "no first buy");
        lockId = CREATOR_LOCK.lock(token, msg.sender, tokensOut, lockCliff, lockVesting);
        emit FirstBuyLocked(token, msg.sender, lockId, tokensOut, lockCliff, lockVesting);
    }

    /// @dev V3's launch, with the first buy sent to `firstBuyTo`: the creator, or the creator lock.
    function _launch(string calldata name, string calldata symbol, bool burnOwnCoin, bool holderRewards, address firstBuyTo)
        private
        returns (address token, uint256 tokensOut)
    {
        require(positionManager != address(0) && lpLocker != address(0) && bpsSource != address(0), "unwired");
        uint256 feeDue = creationFeeDue(msg.sender);
        require(msg.value >= feeDue, "fee");
        uint256 firstBuyEthWei = msg.value - feeDue;

        _setFlag(BURN_OWN_SLOT, burnOwnCoin);
        _setFlag(HOLDERS_SLOT, holderRewards);
        token = _createCore(name, symbol, feeDue, msg.sender);
        _setFlag(BURN_OWN_SLOT, false);
        _setFlag(HOLDERS_SLOT, false);

        if (firstBuyEthWei > 0) {
            require(swapRouter != address(0), "no router");
            uint256 quoteBought;
            (quoteBought, tokensOut) = _buyTokenWithEth(token, firstBuyEthWei, firstBuyTo);
            // The buyer is the creator either way; a locked buy just lands in the lock.
            emit InstantQuoteFirstBuyEth(token, msg.sender, firstBuyEthWei, quoteBought, tokensOut);
            emit InstantQuoteFirstBuy(token, msg.sender, quoteBought, tokensOut);
        }
    }

    // ─── what the choices change ──────────────────────────────────────────────────────────────────────────────

    /// @dev A holder-rewards launch makes a ChimiCoin, which leaves the pad, the burn address, the locker and the
    ///      creator lock out of rewards from the start (the pool follows in `_stampLock`). Other launches keep V3's
    ///      plain coin.
    function _initCode(string calldata name, string calldata symbol, address creator)
        internal
        view
        override
        returns (bytes memory)
    {
        if (!_flag(HOLDERS_SLOT)) return super._initCode(name, symbol, creator);
        address[] memory system = new address[](3);
        system[0] = DEAD;
        system[1] = lpLocker;
        system[2] = address(CREATOR_LOCK);
        return abi.encodePacked(type(ChimiCoin).creationCode, abi.encode(name, symbol, address(this), system));
    }

    function _stampLock(address token, uint256 positionId, address creator) internal override {
        bool burnOwn = _flag(BURN_OWN_SLOT);
        bool holders = _flag(HOLDERS_SLOT);
        if (!burnOwn && !holders) {
            super._stampLock(token, positionId, creator);
            emit FeeChoice(token, false, address(0));
            return;
        }
        IBpsSourceV2 src = IBpsSourceV2(bpsSource);
        // One choice's share (10%), CHIMI's 5% and the creator's 70% with one choice, from the same settings V3 used.
        uint16 choiceBps = src.lpBackingBps();
        uint16 chimiBps = src.lpStakerBps();
        uint16 creatorBps = src.lpCreatorBps();
        // Guards against launching before the settings are in place.
        require(choiceBps > 0 && creatorBps > choiceBps, "choice bps unset");

        address burner;
        if (burnOwn) burner = BURNER.createCoinBurner(token, swapRouter, poolFee);
        address leg = burner;
        uint16 legBps = choiceBps;
        if (holders) {
            // With both choices the leg carries both shares and the creator gives up a second 10%.
            uint16 burnBps;
            if (burnOwn) {
                legBps = choiceBps * 2;
                creatorBps -= choiceBps;
                burnBps = 5_000;
            }
            leg = HOLDER_REWARDS.createCoinRewards(token, burner, burnBps);
            ChimiCoin(token).finishLaunch(pools[token].uniPool);
            emit HolderRewardsChoice(token, leg, choiceBps, burnOwn ? choiceBps : 0);
        }
        ILpLocker(lpLocker)
            .lockPositionWithSplitLaunch(
                positionId, token, address(QUOTE), leg, legBps, stakingPool, chimiBps, creator, creatorBps
            );
        emit FeeChoice(token, burnOwn, burner);
    }

    function _setFlag(bytes32 slot, bool on) private {
        assembly {
            tstore(slot, on)
        }
    }

    function _flag(bytes32 slot) private view returns (bool on) {
        assembly {
            on := tload(slot)
        }
    }
}
