// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LaunchToken18} from "./LaunchToken18.sol";

/// @title ChimiCoinV2
/// @notice The coin a Chimi launch makes when its creator picks a share of the fees for holders, an anti-snipe fall,
///         or both (ChimiPadV5). ChimiCoin (18 decimals, a fixed 1B supply minted once to the pad, no owner, no tax,
///         ETH rewards for the people holding it) plus the anti-snipe fall.
///
///         Holder rewards, unchanged from ChimiCoin: ETH sent to `depositRewards` is shared by every holder in
///         proportion to the coins they hold at that moment, and each holder claims their share whenever they like
///         (`claimRewards`). The launch's system addresses never earn: the pad, the burn address, the locker, the
///         creator lock and, from the end of the launch transaction, the coin's Uniswap pool.
///
///         Anti-snipe (optional, fixed at launch, at most 30 minutes): for `ANTI_SNIPE_SECONDS` after the launch,
///         coins that leave the pool lose a share to the burn address on the way out. The share starts at 99% and
///         falls in a straight line to nothing. So a bot that buys in the launch's first moments pays the full price
///         and keeps a sliver; its ETH stays in the coin's locked liquidity and the coins it didn't get are burned,
///         which leaves every later holder with a larger part of the supply. Selling is never touched, nor are
///         transfers between wallets, and the creator's first buy is made before the fall starts. Once the time is
///         up the coin moves like any other ERC-20, for good.
///
///         The pool can't tell a buy from liquidity being taken out, so both lose the same share during the fall;
///         the launch's own liquidity is locked and its fee sweeps go to the locker, a system address, untouched.
///         A system address is never cut, and none of them can pass coins on to a buyer.
contract ChimiCoinV2 is ERC20 {
    error NotPad();
    error LaunchFinished();
    error RewardTransferFailed();
    error Reentrant();
    error AntiSnipeTooLong();

    uint256 public constant TOTAL_SUPPLY = 1_000_000_000 ether;
    uint256 internal constant MAGNITUDE = 2 ** 128;
    /// @notice Rewards wait until at least this many coins can earn (0.1% of the supply). It keeps the reward per coin
    ///         far from overflow, and stops the first few wei of holders taking a whole deposit.
    uint256 public constant MIN_EARNING_SUPPLY = 1_000_000e18;
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;
    /// @notice The share of the coins leaving the pool that is burned at the start of the fall, in basis points.
    uint16 public constant ANTI_SNIPE_START_BPS = 9_900;
    /// @notice Longest anti-snipe fall.
    uint32 public constant MAX_ANTI_SNIPE = 30 minutes;

    /// @notice The pad that launched the coin; the only caller of `finishLaunch`.
    address public immutable PAD;
    /// @notice How long the anti-snipe fall lasts, in seconds; zero for a coin without one.
    uint32 public immutable ANTI_SNIPE_SECONDS;

    /// @notice The coin's Uniswap pool, named by the pad at the end of the launch.
    address public pool;
    /// @notice When the anti-snipe fall started (the end of the launch transaction); zero until then.
    uint40 public antiSnipeStart;
    /// @notice Set once the launch has named its pool; nothing can be left out of rewards after that.
    bool public launchFinished;
    /// @notice System addresses, which never earn and are never cut.
    mapping(address => bool) public excluded;

    /// @notice Rewards per earning coin so far, times 2^128.
    uint256 public rewardPerTokenMagnified;
    /// @notice Deposited while too few coins could earn; shared with the next deposit that can be.
    uint256 public pendingRewards;
    /// @notice Coins held by system addresses.
    uint256 public excludedSupply;
    /// @notice Everything ever shared out to holders, in wei.
    uint256 public totalRewardsDistributed;
    /// @notice Coins the anti-snipe fall has burned.
    uint256 public antiSnipeBurned;
    /// @notice What each holder has claimed so far, in wei.
    mapping(address => uint256) public rewardsClaimed;
    mapping(address => int256) internal _rewardCorrection;
    bool private _claiming;

    event Excluded(address indexed account);
    event RewardsDeposited(address indexed from, uint256 amount, uint256 distributed);
    event RewardsClaimed(address indexed holder, uint256 amount);
    event AntiSnipeStarted(uint40 start, uint32 duration);
    event AntiSnipeBurned(address indexed to, uint256 burned, uint256 kept);

    /// @param system addresses that never earn; the pad (which receives the supply) and the burn address always are.
    /// @param antiSnipeSeconds how long the anti-snipe fall lasts; zero for none.
    constructor(string memory name_, string memory symbol_, address pad, address[] memory system, uint32 antiSnipeSeconds)
        ERC20(name_, symbol_)
    {
        if (antiSnipeSeconds > MAX_ANTI_SNIPE) revert AntiSnipeTooLong();
        PAD = pad;
        ANTI_SNIPE_SECONDS = antiSnipeSeconds;
        _exclude(pad);
        _exclude(DEAD);
        for (uint256 i; i < system.length; ++i) {
            if (system[i] != address(0)) _exclude(system[i]);
        }
        _mint(pad, TOTAL_SUPPLY);
    }

    /// @notice Called by the pad at the end of the launch, after the creator's first buy, with the coin's pool: the
    ///         pool is left out of rewards, no address can be left out after this, and the anti-snipe fall (if the
    ///         coin has one) starts now.
    function finishLaunch(address pool_) external {
        if (msg.sender != PAD) revert NotPad();
        if (launchFinished) revert LaunchFinished();
        launchFinished = true;
        pool = pool_;
        if (!excluded[pool_]) {
            // Nothing has been shared yet (the coin didn't exist before this transaction), so the pool's correction
            // is still zero and moving its coins out of the earning supply loses nobody anything.
            excluded[pool_] = true;
            excludedSupply += balanceOf(pool_);
            emit Excluded(pool_);
        }
        if (ANTI_SNIPE_SECONDS > 0) {
            antiSnipeStart = uint40(block.timestamp);
            emit AntiSnipeStarted(uint40(block.timestamp), ANTI_SNIPE_SECONDS);
        }
    }

    // ---------------------------------------------------------------- anti-snipe

    /// @notice The share of coins leaving the pool that is burned right now, in basis points: 9,900 as the launch
    ///         ends, falling in a straight line to zero over `ANTI_SNIPE_SECONDS`; zero before, after and without.
    function antiSnipeBps() public view returns (uint256) {
        uint256 start = antiSnipeStart;
        if (start == 0) return 0;
        uint256 elapsed = block.timestamp - start;
        uint256 duration = ANTI_SNIPE_SECONDS;
        if (elapsed >= duration) return 0;
        return (uint256(ANTI_SNIPE_START_BPS) * (duration - elapsed)) / duration;
    }

    /// @notice When the anti-snipe fall is over (zero for a coin without one, or before the launch has finished).
    function antiSnipeEnd() external view returns (uint256) {
        uint256 start = antiSnipeStart;
        return start == 0 ? 0 : start + ANTI_SNIPE_SECONDS;
    }

    // ---------------------------------------------------------------- holder rewards

    /// @notice Coins that earn rewards: everything not held by a system address.
    function earningSupply() public view returns (uint256) {
        return totalSupply() - excludedSupply;
    }

    /// @notice Share the ETH sent with this call among holders, by balance. Anyone may send; the coin's CoinRewards
    ///         sends its holder share of the trading fees. With fewer than MIN_EARNING_SUPPLY earning coins it waits
    ///         for the next deposit.
    function depositRewards() external payable {
        uint256 amount = msg.value + pendingRewards;
        if (amount == 0) return;
        uint256 earning = earningSupply();
        if (earning < MIN_EARNING_SUPPLY) {
            pendingRewards = amount;
            emit RewardsDeposited(msg.sender, msg.value, 0);
            return;
        }
        pendingRewards = 0;
        rewardPerTokenMagnified += (amount * MAGNITUDE) / earning;
        totalRewardsDistributed += amount;
        emit RewardsDeposited(msg.sender, msg.value, amount);
    }

    /// @notice ETH `holder` can claim now.
    function rewardsOf(address holder) public view returns (uint256) {
        if (excluded[holder]) return 0;
        int256 earned = int256(rewardPerTokenMagnified * balanceOf(holder)) + _rewardCorrection[holder];
        return uint256(earned) / MAGNITUDE - rewardsClaimed[holder];
    }

    /// @notice Pay `holder` their rewards in ETH. Anyone may call it; the money always goes to the holder.
    function claimRewards(address holder) external returns (uint256 amount) {
        if (_claiming) revert Reentrant();
        _claiming = true;
        amount = rewardsOf(holder);
        if (amount > 0) {
            rewardsClaimed[holder] += amount;
            (bool ok,) = holder.call{value: amount}("");
            if (!ok) revert RewardTransferFailed();
            emit RewardsClaimed(holder, amount);
        }
        _claiming = false;
    }

    function _exclude(address account) private {
        if (excluded[account]) return;
        excluded[account] = true;
        emit Excluded(account);
    }

    /// @dev During the fall, coins leaving the pool for anyone but a system address lose the fall's share to the burn
    ///      address first.
    function _update(address from, address to, uint256 value) internal override {
        if (antiSnipeStart != 0 && from == pool && !excluded[to]) {
            uint256 burned = (value * antiSnipeBps()) / 10_000;
            if (burned > 0) {
                _move(from, DEAD, burned);
                value -= burned;
                antiSnipeBurned += burned;
                emit AntiSnipeBurned(to, burned, value);
            }
        }
        _move(from, to, value);
    }

    /// @dev Keeps every holder's past rewards where they are when coins move, and the excluded supply in step.
    function _move(address from, address to, uint256 value) private {
        super._update(from, to, value);
        bool fromEarns = from != address(0) && !excluded[from];
        bool toEarns = to != address(0) && !excluded[to];
        int256 moved = int256(rewardPerTokenMagnified * value);
        if (fromEarns) _rewardCorrection[from] += moved;
        else if (from != address(0)) excludedSupply -= value;
        if (toEarns) _rewardCorrection[to] -= moved;
        else if (to != address(0)) excludedSupply += value;
    }
}

/// @title ChimiCoinCode
/// @notice Holds the creation code of the two coins a Chimi launch can make, for the Chimi pad, which has no room
///         left for them in its own code. The pad still creates every coin itself (CREATE2, so a coin's address can
///         be predicted as before); it asks this contract only for the bytes. No state and no owner.
contract ChimiCoinCode {
    /// @notice The plain coin (LaunchToken18): a launch with no holders' share and no anti-snipe.
    function plainInitCode(string calldata name, string calldata symbol, address pad) external pure returns (bytes memory) {
        return abi.encodePacked(type(LaunchToken18).creationCode, abi.encode(name, symbol, pad));
    }

    /// @notice ChimiCoinV2: a launch with a holders' share, anti-snipe, or both.
    function initCode(
        string calldata name,
        string calldata symbol,
        address pad,
        address[] calldata system,
        uint32 antiSnipeSeconds
    ) external pure returns (bytes memory) {
        return abi.encodePacked(type(ChimiCoinV2).creationCode, abi.encode(name, symbol, pad, system, antiSnipeSeconds));
    }
}
