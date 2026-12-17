// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {ChimiHolderRewardsUpgrade} from "./ChimiHolderRewardsUpgrade.sol";
import {ChimiFeeChoice} from "./ChimiFeeChoice.sol";
import {ChimiHolderRewards} from "../src/ChimiHolderRewards.sol";
import {ChimiPadV3} from "../src/ChimiPadV3.sol";
import {ChimiPadV4} from "../src/ChimiPadV4.sol";

interface IOwnedHR {
    function owner() external view returns (address);
}

/// @notice Rewards to holders, on the live Chimi pad on GIWA Sepolia (chain 91342). Deploys the ChimiHolderRewards
///         and the pad's new implementation (ChimiPadV4: V3's fee choice and creator lock, plus "Rewards to holders"),
///         upgrades the pad, checks what it left behind, and adds "holderRewards" to web/public/deployments.json.
///         Coins already launched, the fee settings, the burner and the creator lock are untouched.
///
///         Run from contracts/, signed by the owner of the pad's ProxyAdmin:
///           PRIVATE_KEY=0x… FOUNDRY_PROFILE=deploy forge script script/DeployChimiHolderRewards.s.sol \
///             --rpc-url https://sepolia-rpc.giwa.io --broadcast --slow
///         Without PRIVATE_KEY it broadcasts as `--sender` (for a fork with `--unlocked`).
contract DeployChimiHolderRewards is Script {
    uint256 internal constant CHAIN_GIWA_SEPOLIA = 91342;
    string internal constant DEPLOYMENTS = "./../web/public/deployments.json";

    function run() external {
        require(block.chainid == CHAIN_GIWA_SEPOLIA, "chain");
        string memory json = vm.readFile(DEPLOYMENTS);
        require(!vm.keyExistsJson(json, ".holderRewards"), "deployments.json already has holderRewards");
        address pad = vm.parseJsonAddress(json, ".factory");
        address burner = vm.parseJsonAddress(json, ".burner.address");
        address creatorLock = vm.parseJsonAddress(json, ".creatorLock.address");
        uint256 pk = vm.envOr("PRIVATE_KEY", uint256(0));
        address sender = pk == 0 ? msg.sender : vm.addr(pk);

        // Checks before anything is sent.
        address admin = ChimiFeeChoice.proxyAdmin(pad);
        require(IOwnedHR(admin).owner() == sender, "signer doesn't own the pad's ProxyAdmin");
        ChimiPadV3 v3 = ChimiPadV3(payable(pad));
        require(address(v3.BURNER()) == burner, "the pad's burner isn't the one in deployments.json");
        require(address(v3.CREATOR_LOCK()) == creatorLock, "the pad isn't on V3 with this creator lock");
        address padOwner = v3.owner();
        address stakingPool = v3.stakingPool();
        uint256 coinsBefore = v3.allTokensLength();

        if (pk == 0) vm.startBroadcast();
        else vm.startBroadcast(pk);
        ChimiHolderRewardsUpgrade.Addresses memory a = ChimiHolderRewardsUpgrade.deploy(pad, burner, creatorLock);
        ChimiHolderRewardsUpgrade.wire(a, pad);
        vm.stopBroadcast();

        // What it should have left behind.
        ChimiPadV4 v4 = ChimiPadV4(payable(pad));
        require(address(v4.HOLDER_REWARDS()) == a.holderRewards, "pad not upgraded");
        require(ChimiHolderRewards(a.holderRewards).PAD() == pad, "holder rewards' pad");
        require(ChimiHolderRewards(a.holderRewards).rewardCoinsLength() == 0, "holder rewards not empty");
        require(address(v4.BURNER()) == burner, "burner");
        require(address(v4.CREATOR_LOCK()) == creatorLock, "creator lock");
        require(v4.owner() == padOwner, "owner");
        require(v4.stakingPool() == stakingPool, "staker leg");
        require(v4.allTokensLength() == coinsBefore, "coins");

        console2.log("holderRewards", a.holderRewards);
        console2.log("padImpl", a.padImpl);
        console2.log("block", block.number);

        string memory entry = string.concat(
            '"holderRewards": {\n',
            '    "address": "',
            vm.toString(a.holderRewards),
            '",\n',
            '    "block": ',
            vm.toString(block.number),
            "\n",
            "  },\n",
            '  "tips": {'
        );
        string memory out = vm.replace(json, '"tips": {', entry);
        require(keccak256(bytes(out)) != keccak256(bytes(json)), "couldn't place holderRewards in deployments.json");
        vm.writeFile(DEPLOYMENTS, out);
    }
}
