// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {ChimiEthPayouts} from "./ChimiEthPayouts.sol";
import {ChimiFeeChoice} from "./ChimiFeeChoice.sol";
import {MonLock} from "../src/MonLock.sol";

interface IOwnedEP {
    function owner() external view returns (address);
}

/// @notice Fees paid in ETH, on the live Chimi lockers on GIWA Sepolia (chain 91342). For each DEX's locker it deploys
///         a new implementation and upgrades the locker to it, then checks that the locker's settings and every lock
///         are what they were, and adds "ethPayouts" to web/public/deployments.json. After it, a sweep pays a creator's
///         and the platform's share of the ETH side as ETH when the wallet is a plain one; a contract keeps getting
///         wrapped ETH. Coins, pools, the pad, the burns and the holder rewards are untouched.
///
///         Run from contracts/, signed by the owner of the lockers' ProxyAdmins. The default profile, which the live
///         lockers were built with:
///           PRIVATE_KEY=0x… forge script script/DeployChimiEthPayouts.s.sol \
///             --rpc-url https://sepolia-rpc.giwa.io --broadcast --slow
///         Without PRIVATE_KEY it broadcasts as `--sender` (for a fork with `--unlocked`).
contract DeployChimiEthPayouts is Script {
    uint256 internal constant CHAIN_GIWA_SEPOLIA = 91342;
    string internal constant DEPLOYMENTS = "./../web/public/deployments.json";

    function run() external {
        require(block.chainid == CHAIN_GIWA_SEPOLIA, "chain");
        string memory json = vm.readFile(DEPLOYMENTS);
        require(!vm.keyExistsJson(json, ".ethPayouts"), "deployments.json already has ethPayouts");
        address weth = vm.parseJsonAddress(json, ".weth");
        address[] memory lockers = _lockers(json);
        uint256 pk = vm.envOr("PRIVATE_KEY", uint256(0));
        address sender = pk == 0 ? msg.sender : vm.addr(pk);

        // Checks before anything is sent.
        bytes32[] memory before = new bytes32[](lockers.length);
        for (uint256 i; i < lockers.length; i++) {
            require(
                IOwnedEP(ChimiFeeChoice.proxyAdmin(lockers[i])).owner() == sender,
                "signer doesn't own a locker's ProxyAdmin"
            );
            (bool upgraded,) = lockers[i].staticcall(abi.encodeWithSignature("WETH9()"));
            require(!upgraded, "a locker already pays in ETH");
            before[i] = ChimiEthPayouts.stateHash(lockers[i]);
        }

        address[] memory impls = new address[](lockers.length);
        if (pk == 0) vm.startBroadcast();
        else vm.startBroadcast(pk);
        for (uint256 i; i < lockers.length; i++) {
            impls[i] = ChimiEthPayouts.deploy(lockers[i]);
            ChimiEthPayouts.wire(lockers[i], impls[i]);
        }
        vm.stopBroadcast();

        // What it should have left behind.
        for (uint256 i; i < lockers.length; i++) {
            require(MonLock(payable(lockers[i])).WETH9() == weth, "the locker's wrapped ETH");
            require(ChimiEthPayouts.stateHash(lockers[i]) == before[i], "the upgrade changed a lock or a setting");
            console2.log("locker", lockers[i]);
            console2.log("  implementation", impls[i]);
            console2.log("  locks", MonLock(payable(lockers[i])).lockedCount());
        }
        console2.log("block", block.number);

        string memory entry =
            string.concat('"ethPayouts": {\n', '    "block": ', vm.toString(block.number), "\n", "  },\n", '  "tips": {');
        string memory out = vm.replace(json, '"tips": {', entry);
        require(keccak256(bytes(out)) != keccak256(bytes(json)), "couldn't place ethPayouts in deployments.json");
        vm.writeFile(DEPLOYMENTS, out);
    }

    /// @dev Every DEX's locker, or the one locker of a deployment from before the second DEX.
    function _lockers(string memory json) internal view returns (address[] memory lockers) {
        uint256 n;
        while (vm.keyExistsJson(json, string.concat(".dexes[", vm.toString(n), "]"))) n++;
        if (n == 0) {
            lockers = new address[](1);
            lockers[0] = vm.parseJsonAddress(json, ".locker");
            return lockers;
        }
        lockers = new address[](n);
        for (uint256 i; i < n; i++) {
            lockers[i] = vm.parseJsonAddress(json, string.concat(".dexes[", vm.toString(i), "].locker"));
        }
    }
}
