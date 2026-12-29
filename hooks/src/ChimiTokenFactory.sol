// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ChimiToken} from "./ChimiToken.sol";

/// @notice CREATE2 factory for {ChimiToken}, so a launch's coin address can be known before it launches
/// (`ChimiLauncher.quoteLaunch`).
contract ChimiTokenFactory {
    error OnlyLauncher();

    address public immutable launcher;

    constructor(address launcher_) {
        launcher = launcher_;
    }

    function deployToken(
        bytes32 salt,
        string calldata name,
        string calldata symbol,
        address owner_,
        address mintTo,
        uint256 supply,
        address[] calldata exempt
    ) external returns (address token) {
        if (msg.sender != launcher) revert OnlyLauncher();
        token = address(new ChimiToken{salt: salt}(name, symbol, owner_, mintTo, supply, exempt));
    }

    function predictToken(
        bytes32 salt,
        string calldata name,
        string calldata symbol,
        address owner_,
        address mintTo,
        uint256 supply,
        address[] calldata exempt
    ) external view returns (address token) {
        bytes32 initCodeHash = keccak256(
            abi.encodePacked(type(ChimiToken).creationCode, abi.encode(name, symbol, owner_, mintTo, supply, exempt))
        );
        token = address(uint160(uint256(keccak256(abi.encodePacked(hex"ff", address(this), salt, initCodeHash)))));
    }
}
