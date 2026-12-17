// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IWETH9Rewards {
    function deposit() external payable;
    function withdraw(uint256 wad) external;
    function balanceOf(address who) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
}

interface IChimiCoinRewards {
    function depositRewards() external payable;
}

/// @title CoinRewards
/// @notice One per Chimi coin whose creator ticked "Rewards to holders" at launch. The locker sends this coin's
///         holder share of its ETH trading fees here as WETH (the lock's "backing" leg). `share` passes it on: the
///         holders' part goes into the coin as ETH (ChimiCoin.depositRewards), where every holder can claim their
///         part; when the creator also ticked "burn my coin", the lock's leg carries that 10% too and `share` sends
///         it, as WETH, to the coin's CoinBurner, which the keeper spends on buying the coin back and burning it.
///         Anyone may call `share`: the money can only go to the coin's holders or its burner.
///
///         Deployed once as an implementation; each coin gets a minimal clone with the coin, its burner and the
///         burner's share appended to the clone's code, so they can't change.
contract CoinRewards is ReentrancyGuard {
    /// @notice The ChimiHolderRewards that created this clone's code.
    address public immutable HUB;
    IWETH9Rewards public immutable WETH;

    /// @notice ETH shared with the coin's holders, and WETH passed to its burner, all time.
    uint256 public totalToHolders;
    uint256 public totalToBurner;

    event Shared(uint256 toHolders, uint256 toBurner);

    constructor(address weth) {
        HUB = msg.sender;
        WETH = IWETH9Rewards(weth);
    }

    /// @dev Kept empty: WETH9's withdraw sends ETH here with a 2,300-gas stipend.
    receive() external payable {}

    /// @notice The coin, its burner (zero if it doesn't burn itself) and the burner's share of what arrives here, in
    ///         basis points, fixed when this was created.
    function config() public view returns (address coin, address burner, uint16 burnBps) {
        return abi.decode(Clones.fetchCloneArgs(address(this)), (address, address, uint16));
    }

    function coin() external view returns (address c) {
        (c,,) = config();
    }

    /// @notice WETH (and any ETH) waiting to be shared.
    function pending() external view returns (uint256) {
        return WETH.balanceOf(address(this)) + address(this).balance;
    }

    /// @notice Pass on everything waiting here: the burner's share to the burner as WETH, the rest to the coin's
    ///         holders as ETH.
    function share() external nonReentrant returns (uint256 toHolders, uint256 toBurner) {
        (address c, address burner, uint16 burnBps) = config();
        uint256 wrapped = WETH.balanceOf(address(this));
        uint256 total = wrapped + address(this).balance;
        if (total == 0) return (0, 0);
        toBurner = (total * burnBps) / 10_000;
        if (toBurner > 0) {
            if (wrapped < toBurner) {
                WETH.deposit{value: toBurner - wrapped}();
                wrapped = toBurner;
            }
            require(WETH.transfer(burner, toBurner), "burner");
            wrapped -= toBurner;
        }
        if (wrapped > 0) WETH.withdraw(wrapped);
        toHolders = address(this).balance;
        if (toHolders > 0) IChimiCoinRewards(c).depositRewards{value: toHolders}();
        totalToHolders += toHolders;
        totalToBurner += toBurner;
        emit Shared(toHolders, toBurner);
    }
}

/// @title ChimiHolderRewards
/// @notice Creates each holder-rewards coin's CoinRewards, at launch, for the Chimi pad. No owner and no keeper: the
///         pad is the only caller of `createCoinRewards`, and `share` on any coin's rewards is open to anyone.
contract ChimiHolderRewards {
    /// @notice The only caller allowed to create a coin's rewards: the Chimi pad.
    address public immutable PAD;
    address public immutable WETH;
    /// @notice The code every coin's rewards run.
    address public immutable COIN_REWARDS_IMPL;

    /// @notice Each coin's CoinRewards; zero for a coin without holder rewards.
    mapping(address => address) public rewardsOf;
    /// @notice Every coin with holder rewards, in launch order.
    address[] public rewardCoins;

    event CoinRewardsCreated(address indexed coin, address rewards, address burner, uint16 burnBps);

    error NotPad();
    error ZeroAddress();
    error BadBurn();

    constructor(address weth, address pad) {
        if (weth == address(0) || pad == address(0)) revert ZeroAddress();
        WETH = weth;
        PAD = pad;
        COIN_REWARDS_IMPL = address(new CoinRewards(weth));
    }

    /// @notice The pad calls this while launching a coin with holder rewards. `burner` gets `burnBps` of what the
    ///         coin's rewards receive (both zero when the coin doesn't burn itself).
    function createCoinRewards(address coin, address burner, uint16 burnBps) external returns (address rewards) {
        if (msg.sender != PAD) revert NotPad();
        if (coin == address(0)) revert ZeroAddress();
        if (burnBps > 10_000 || (burner == address(0)) != (burnBps == 0)) revert BadBurn();
        rewards = rewardsOf[coin];
        if (rewards != address(0)) return rewards;
        rewards = Clones.cloneDeterministicWithImmutableArgs(
            COIN_REWARDS_IMPL, abi.encode(coin, burner, burnBps), bytes32(uint256(uint160(coin)))
        );
        rewardsOf[coin] = rewards;
        rewardCoins.push(coin);
        emit CoinRewardsCreated(coin, rewards, burner, burnBps);
    }

    function rewardCoinsLength() external view returns (uint256) {
        return rewardCoins.length;
    }
}
