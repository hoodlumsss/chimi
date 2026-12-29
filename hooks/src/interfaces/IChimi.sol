// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";

interface IChimiLauncher {
    /// @notice Pool key for a launched token. Reverts if the token was not launched here.
    function poolKeyOf(address token) external view returns (PoolKey memory);
}

interface IChimiRouter {
    function buyExactIn(address token, uint256 minOut, address to, uint256 deadline)
        external
        payable
        returns (uint256 out);
}

/// @notice What the launcher needs from a launched coin.
interface IChimiLaunchToken {
    function transfer(address to, uint256 amount) external returns (bool);
    function startLaunchWindow(uint64 duration, uint16 maxWalletBps) external;
}

interface IChimiTokenFactory {
    function deployToken(
        bytes32 salt,
        string calldata name,
        string calldata symbol,
        address owner_,
        address mintTo,
        uint256 supply,
        address[] calldata exempt
    ) external returns (address token);

    function predictToken(
        bytes32 salt,
        string calldata name,
        string calldata symbol,
        address owner_,
        address mintTo,
        uint256 supply,
        address[] calldata exempt
    ) external view returns (address token);
}
