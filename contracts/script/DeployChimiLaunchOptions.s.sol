// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {ChimiLaunchOptionsUpgrade} from "./ChimiLaunchOptionsUpgrade.sol";
import {ChimiFeeChoice} from "./ChimiFeeChoice.sol";
import {ChimiHolderRewards} from "../src/ChimiHolderRewards.sol";
import {ChimiPadV4} from "../src/ChimiPadV4.sol";
import {ChimiPadV5} from "../src/ChimiPadV5.sol";

interface IOwnedLO {
    function owner() external view returns (address);
}

/// @notice The holders' share a creator picks, and anti-snipe, on the live Chimi pad on GIWA Sepolia (chain 91342).
///         Deploys the ChimiCoinCode and the pad's new implementation (ChimiPadV5), upgrades the pad, checks what it
///         left behind, and adds "launchOptions" to web/public/deployments.json. Coins already launched, the fee
///         settings, the burner, the creator lock and the holder rewards are untouched.
///
///         Run from contracts/, signed by the owner of the pad's ProxyAdmin:
///           PRIVATE_KEY=0x… forge script script/DeployChimiLaunchOptions.s.sol \
///             --rpc-url https://sepolia-rpc.giwa.io --broadcast --slow
///         Without PRIVATE_KEY it broadcasts as `--sender` (for a fork with `--unlocked`).
contract DeployChimiLaunchOptions is Script {
    uint256 internal constant CHAIN_GIWA_SEPOLIA = 91342;
    string internal constant DEPLOYMENTS = "./../web/public/deployments.json";

    function run() external {
        require(block.chainid == CHAIN_GIWA_SEPOLIA, "chain");
        string memory json = vm.readFile(DEPLOYMENTS);
        require(!vm.keyExistsJson(json, ".launchOptions"), "deployments.json already has launchOptions");
        address pad = vm.parseJsonAddress(json, ".factory");
        address burner = vm.parseJsonAddress(json, ".burner.address");
        address creatorLock = vm.parseJsonAddress(json, ".creatorLock.address");
        address holderRewards = vm.parseJsonAddress(json, ".holderRewards.address");
        uint256 pk = vm.envOr("PRIVATE_KEY", uint256(0));
        address sender = pk == 0 ? msg.sender : vm.addr(pk);

        // Checks before anything is sent.
        address admin = ChimiFeeChoice.proxyAdmin(pad);
        require(IOwnedLO(admin).owner() == sender, "signer doesn't own the pad's ProxyAdmin");
        ChimiPadV4 v4 = ChimiPadV4(payable(pad));
        require(address(v4.BURNER()) == burner, "the pad's burner isn't the one in deployments.json");
        require(address(v4.CREATOR_LOCK()) == creatorLock, "the pad's creator lock isn't the one in deployments.json");
        require(address(v4.HOLDER_REWARDS()) == holderRewards, "the pad isn't on V4 with these holder rewards");
        address padOwner = v4.owner();
        address stakingPool = v4.stakingPool();
        address locker = v4.lpLocker();
        uint256 coinsBefore = v4.allTokensLength();
        uint256 rewardCoinsBefore = ChimiHolderRewards(holderRewards).rewardCoinsLength();

        if (pk == 0) vm.startBroadcast();
        else vm.startBroadcast(pk);
        ChimiLaunchOptionsUpgrade.Addresses memory a =
            ChimiLaunchOptionsUpgrade.deploy(pad, burner, creatorLock, holderRewards);
        ChimiLaunchOptionsUpgrade.wire(a, pad);
        vm.stopBroadcast();

        // What it should have left behind.
        ChimiPadV5 v5 = ChimiPadV5(payable(pad));
        require(address(v5.COIN_CODE()) == a.coinCode && a.coinCode.code.length > 0, "pad not upgraded");
        require(v5.maxHolderRewardBps(true) == 7_000 && v5.maxHolderRewardBps(false) == 8_000, "holders' share limits");
        require(address(v5.HOLDER_REWARDS()) == holderRewards, "holder rewards");
        require(address(v5.BURNER()) == burner, "burner");
        require(address(v5.CREATOR_LOCK()) == creatorLock, "creator lock");
        require(v5.owner() == padOwner, "owner");
        require(v5.stakingPool() == stakingPool, "staker leg");
        require(v5.lpLocker() == locker, "locker");
        require(v5.allTokensLength() == coinsBefore, "coins");
        require(ChimiHolderRewards(holderRewards).rewardCoinsLength() == rewardCoinsBefore, "reward coins");

        console2.log("coinCode", a.coinCode);
        console2.log("padImpl", a.padImpl);
        console2.log("block", block.number);

        string memory entry = string.concat(
            '"launchOptions": {\n',
            '    "coinCode": "',
            vm.toString(a.coinCode),
            '",\n',
            '    "block": ',
            vm.toString(block.number),
            "\n",
            "  },\n",
            '  "tips": {'
        );
        string memory out = vm.replace(json, '"tips": {', entry);
        require(keccak256(bytes(out)) != keccak256(bytes(json)), "couldn't place launchOptions in deployments.json");
        vm.writeFile(DEPLOYMENTS, out);
    }
}
