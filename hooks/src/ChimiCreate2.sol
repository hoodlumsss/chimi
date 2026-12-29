// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Minimal CREATE2 deployer the hook salt is mined against.
/// @dev Used instead of the shared deterministic deployer so a fresh local chain works.
contract ChimiCreate2 {
    function deploy(bytes32 salt, bytes memory code) external returns (address addr) {
        assembly ("memory-safe") {
            addr := create2(0, add(code, 0x20), mload(code), salt)
        }
        require(addr != address(0), "create2 failed");
    }
}
