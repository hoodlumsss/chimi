// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";

import {ChimiLiquidity} from "../src/ChimiLiquidity.sol";
import {IWETH} from "../src/interfaces/IWETH.sol";
import {IChimiLauncher} from "../src/interfaces/IChimi.sol";

interface ILauncherLinks {
    function poolManager() external view returns (address);
    function weth() external view returns (address);
}

/// @notice The liquidity contract for a hook set that is already live without one: what the site's Liquidity page
///         adds, removes and collects through on a hook coin's pool. Reads the set from "hooks" in
///         web/public/deployments.json and adds "liquidity" to it. One contract, about 3M gas. It has no owner and
///         touches nothing that is live, so any wallet may send it.
///
///         A set deployed by DeployChimiHooks from now on already has one: this script is only for the set that came
///         before the liquidity contract did. It refuses when "liquidity" is already there.
///
///         Run from hooks/:
///           PRIVATE_KEY=0x… forge script script/DeployChimiLiquidity.s.sol \
///             --rpc-url https://sepolia-rpc.giwa.io --broadcast --slow
///         Without PRIVATE_KEY it broadcasts as `--sender` (for a fork with `--unlocked`).
contract DeployChimiLiquidity is Script {
    uint256 internal constant CHAIN_GIWA_SEPOLIA = 91342;
    string internal constant DEPLOYMENTS = "./../web/public/deployments.json";

    function run() external {
        require(block.chainid == CHAIN_GIWA_SEPOLIA, "chain");
        string memory json = vm.readFile(DEPLOYMENTS);
        require(vm.keyExistsJson(json, ".hooks"), "no hooks in deployments.json");
        require(!vm.keyExistsJson(json, ".hooks.liquidity"), "deployments.json already has a liquidity contract");
        address launcher = vm.parseJsonAddress(json, ".hooks.launcher");
        address poolManager = vm.parseJsonAddress(json, ".hooks.poolManager");
        address coinFactory = vm.parseJsonAddress(json, ".hooks.coinFactory");
        address weth = vm.parseJsonAddress(json, ".weth");

        // Checks before anything is sent.
        require(launcher.code.length > 0, "no launcher at the address in deployments.json");
        require(ILauncherLinks(launcher).poolManager() == poolManager, "launcher pool manager");
        require(ILauncherLinks(launcher).weth() == weth, "launcher wrapped ETH");

        uint256 pk = vm.envOr("PRIVATE_KEY", uint256(0));
        if (pk == 0) vm.startBroadcast();
        else vm.startBroadcast(pk);
        ChimiLiquidity liquidity = new ChimiLiquidity(IPoolManager(poolManager), IWETH(weth), IChimiLauncher(launcher));
        vm.stopBroadcast();

        require(address(liquidity.launcher()) == launcher, "liquidity launcher");
        require(address(liquidity.poolManager()) == poolManager, "liquidity pool manager");
        require(address(liquidity.weth()) == weth, "liquidity wrapped ETH");
        console2.log("launcher ", launcher);
        console2.log("liquidity", address(liquidity));

        // Goes in after the coin factory's line, which is the only place that address is written.
        string memory after_ = string.concat('    "coinFactory": "', vm.toString(coinFactory), '",\n');
        string memory out = vm.replace(
            json, after_, string.concat(after_, '    "liquidity": "', vm.toString(address(liquidity)), '",\n')
        );
        require(keccak256(bytes(out)) != keccak256(bytes(json)), "couldn't place liquidity in deployments.json");
        vm.writeFile(DEPLOYMENTS, out);
        require(
            vm.parseJsonAddress(vm.readFile(DEPLOYMENTS), ".hooks.liquidity") == address(liquidity),
            "deployments.json liquidity"
        );
    }
}
