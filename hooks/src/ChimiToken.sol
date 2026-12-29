// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @notice The coin every ChimiLauncher launch deploys: a fixed-supply ERC-20 with a short launch window (a cap on
/// what one wallet may hold) and ETH rewards for holders.
///
/// Holder rewards: ETH sent to `depositRewards` is shared by every holder in proportion to the tokens
/// they hold at that moment, and each holder claims their share whenever they like (`claimRewards`). The usual
/// "dividend token" bookkeeping: a running reward per token, and a per-holder correction that moves with every
/// transfer, so tokens bought after a deposit never earn from it and tokens sold keep what they had already earned.
/// The launch's system addresses (the pool manager, which holds the pool's tokens, the locker, the hook, the launcher,
/// 0x…dEaD and the creator lock) never earn: their tokens are left out of the share. These are the same addresses the
/// launch window exempts.
contract ChimiToken is ERC20, Ownable {
    error WindowAlreadyArmed();
    error MaxWalletExceeded();
    error RewardTransferFailed();
    error Reentrant();

    /// @notice 0 = not armed yet (pre-launch), 1 = armed with no window, else window end timestamp.
    uint64 public windowEnd;
    /// @notice Absolute per-wallet balance cap for non-exempt wallets while the window is open.
    uint256 public windowMaxWallet;
    /// @notice System addresses: exempt from the launch window, and never earn holder rewards.
    mapping(address => bool) public windowExempt;

    uint256 internal constant MAGNITUDE = 2 ** 128;
    /// @notice Rewards wait until at least this many tokens can earn (0.1% of the supply). It keeps the reward per
    /// token far from overflow, and stops the first few wei of holders taking a whole deposit.
    uint256 public constant MIN_EARNING_SUPPLY = 1_000_000e18;

    /// @notice Rewards per earning token so far, times 2^128.
    uint256 public rewardPerTokenMagnified;
    /// @notice Deposited while too few tokens could earn; shared with the next deposit that can be.
    uint256 public pendingRewards;
    /// @notice Tokens held by system addresses, which never earn.
    uint256 public excludedSupply;
    /// @notice Everything ever shared out to holders, in wei.
    uint256 public totalRewardsDistributed;
    /// @notice What each holder has claimed so far, in wei.
    mapping(address => uint256) public rewardsClaimed;
    mapping(address => int256) internal _rewardCorrection;
    bool private _claiming;

    event LaunchWindowStarted(uint64 endsAt, uint256 maxWallet);
    event RewardsDeposited(address indexed from, uint256 amount, uint256 distributed);
    event RewardsClaimed(address indexed holder, uint256 amount);

    constructor(
        string memory name_,
        string memory symbol_,
        address owner_,
        address mintTo,
        uint256 supply,
        address[] memory exempt
    ) ERC20(name_, symbol_) Ownable(owner_) {
        for (uint256 i; i < exempt.length; ++i) {
            windowExempt[exempt[i]] = true;
        }
        _mint(mintTo, supply);
    }

    /// @notice Start the launch window. One-shot, launcher only, called at the end of the launch tx.
    function startLaunchWindow(uint64 duration, uint16 maxWalletBps) external onlyOwner {
        if (windowEnd != 0) revert WindowAlreadyArmed();
        if (duration == 0) {
            windowEnd = 1;
            return;
        }
        windowEnd = uint64(block.timestamp) + duration;
        windowMaxWallet = (totalSupply() * maxWalletBps) / 10_000;
        emit LaunchWindowStarted(windowEnd, windowMaxWallet);
    }

    // ---------------------------------------------------------------- holder rewards

    /// @notice Tokens that earn rewards: everything not held by a system address.
    function earningSupply() public view returns (uint256) {
        return totalSupply() - excludedSupply;
    }

    /// @notice Share the ETH sent with this call among holders, by balance. Anyone may send; the hook sends each
    /// launch's holder share. With fewer than MIN_EARNING_SUPPLY earning tokens it waits for the next deposit.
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
        if (windowExempt[holder]) return 0;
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

    /// @dev Keeps every holder's past rewards where they are when tokens move, and the excluded supply in step.
    function _moveRewards(address from, address to, uint256 value) private {
        bool fromEarns = from != address(0) && !windowExempt[from];
        bool toEarns = to != address(0) && !windowExempt[to];
        int256 moved = int256(rewardPerTokenMagnified * value);
        if (fromEarns) _rewardCorrection[from] += moved;
        else if (from != address(0)) excludedSupply -= value;
        if (toEarns) _rewardCorrection[to] -= moved;
        else if (to != address(0)) excludedSupply += value;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        _moveRewards(from, to, value);
        uint64 end = windowEnd;
        if (end > 1 && block.timestamp < end && to != address(0) && !windowExempt[to]) {
            if (balanceOf(to) > windowMaxWallet) revert MaxWalletExceeded();
        }
    }
}
