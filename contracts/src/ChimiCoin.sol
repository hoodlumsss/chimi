// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title ChimiCoin
/// @notice The coin a Chimi launch makes when its creator ticks "Rewards to holders": LaunchToken18 (18 decimals, a
///         fixed 1B supply minted once to the pad, no owner, no tax) plus ETH rewards for the people holding it.
///
///         ETH sent to `depositRewards` is shared by every holder in proportion to the coins they hold at that moment,
///         and each holder claims their share whenever they like (`claimRewards`). The usual "dividend token"
///         bookkeeping: a running reward per coin, and a per-holder correction that moves with every transfer, so
///         coins bought after a deposit never earn from it and coins sold keep what they had already earned.
///         The same design as Lite's NilToken, without its launch window.
///
///         The launch's system addresses never earn: the pad, the burn address, the locker, the creator lock (a
///         creator's locked first buy starts earning once it is claimed out of the lock) and, from the end of the
///         launch transaction, the coin's Uniswap pool, which holds the unsold supply.
contract ChimiCoin is ERC20 {
    error NotPad();
    error LaunchFinished();
    error RewardTransferFailed();
    error Reentrant();

    uint256 public constant TOTAL_SUPPLY = 1_000_000_000 ether;
    uint256 internal constant MAGNITUDE = 2 ** 128;
    /// @notice Rewards wait until at least this many coins can earn (0.1% of the supply). It keeps the reward per coin
    ///         far from overflow, and stops the first few wei of holders taking a whole deposit.
    uint256 public constant MIN_EARNING_SUPPLY = 1_000_000e18;

    /// @notice The pad that launched the coin; the only caller of `finishLaunch`.
    address public immutable PAD;
    /// @notice Set once the launch has named its pool; nothing can be left out of rewards after that.
    bool public launchFinished;
    /// @notice System addresses, which never earn.
    mapping(address => bool) public excluded;

    /// @notice Rewards per earning coin so far, times 2^128.
    uint256 public rewardPerTokenMagnified;
    /// @notice Deposited while too few coins could earn; shared with the next deposit that can be.
    uint256 public pendingRewards;
    /// @notice Coins held by system addresses.
    uint256 public excludedSupply;
    /// @notice Everything ever shared out to holders, in wei.
    uint256 public totalRewardsDistributed;
    /// @notice What each holder has claimed so far, in wei.
    mapping(address => uint256) public rewardsClaimed;
    mapping(address => int256) internal _rewardCorrection;
    bool private _claiming;

    event Excluded(address indexed account);
    event RewardsDeposited(address indexed from, uint256 amount, uint256 distributed);
    event RewardsClaimed(address indexed holder, uint256 amount);

    /// @param system addresses that never earn; the pad (which receives the supply) is always one of them.
    constructor(string memory name_, string memory symbol_, address pad, address[] memory system) ERC20(name_, symbol_) {
        PAD = pad;
        _exclude(pad);
        for (uint256 i; i < system.length; ++i) {
            if (system[i] != address(0)) _exclude(system[i]);
        }
        _mint(pad, TOTAL_SUPPLY);
    }

    /// @notice Called by the pad at the end of the launch with the coin's pool, before anyone else holds the coin:
    ///         the pool is left out of rewards, and no address can be left out after this.
    function finishLaunch(address pool) external {
        if (msg.sender != PAD) revert NotPad();
        if (launchFinished) revert LaunchFinished();
        launchFinished = true;
        if (!excluded[pool]) {
            // Nothing has been shared yet (no one but the pad could have sent rewards with a reason to), so the pool's
            // correction is still zero and moving its coins out of the earning supply loses nobody anything.
            excluded[pool] = true;
            excludedSupply += balanceOf(pool);
            emit Excluded(pool);
        }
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

    /// @dev Keeps every holder's past rewards where they are when coins move, and the excluded supply in step.
    function _update(address from, address to, uint256 value) internal override {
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
