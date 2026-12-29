// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {HookMiner} from "@uniswap/v4-periphery/src/utils/HookMiner.sol";

import {ChimiLauncher} from "../src/ChimiLauncher.sol";
import {ChimiHook} from "../src/ChimiHook.sol";
import {ChimiRouter} from "../src/ChimiRouter.sol";
import {ChimiTokenFactory} from "../src/ChimiTokenFactory.sol";
import {ChimiCreate2} from "../src/ChimiCreate2.sol";
import {IWETH} from "../src/interfaces/IWETH.sol";
import {IChimiLauncher, IChimiRouter, IChimiTokenFactory} from "../src/interfaces/IChimi.sol";

interface ILockerBeneficiary {
    function defaultBeneficiary() external view returns (address);
}

/// @notice Chimi's hook launches on GIWA Sepolia (chain 91342): a Uniswap v4 PoolManager of Chimi's own (GIWA has no
///         official one), the launcher with its locker and first-buy lock, the coin factory, the router and the hook.
///         Adds "hooks" to web/public/deployments.json, which is what turns the new launches on in the site.
///         Nothing already live is touched: the first pad, its coins, its lockers, the burner and the holder rewards
///         stay as they are.
///
///         Where the money goes, read from what is live so nothing is typed by hand:
///           platform share  -> the wallet the live 2% locker pays (override with TREASURY)
///           CHIMI flywheel  -> the live ChimiBurner, as wrapped ETH (the burner counts it in pendingChimi())
///           keeper          -> the burner's keeper (it may run coin buybacks; everything else is open to anyone)
///
///         Run from hooks/, signed by the wallet that should own it all:
///           PRIVATE_KEY=0x… forge script script/DeployChimiHooks.s.sol \
///             --rpc-url https://sepolia-rpc.giwa.io --broadcast --slow
///         Without PRIVATE_KEY it broadcasts as `--sender` (for a fork with `--unlocked`).
///         POOL_MANAGER=0x… uses a PoolManager that is already there instead of deploying one.
contract DeployChimiHooks is Script {
    uint256 internal constant CHAIN_GIWA_SEPOLIA = 91342;
    string internal constant DEPLOYMENTS = "./../web/public/deployments.json";

    struct Out {
        address poolManager;
        ChimiLauncher launcher;
        ChimiTokenFactory factory;
        ChimiRouter router;
        ChimiHook hook;
    }

    function run() external {
        require(block.chainid == CHAIN_GIWA_SEPOLIA, "chain");
        string memory json = vm.readFile(DEPLOYMENTS);
        require(!vm.keyExistsJson(json, ".hooks"), "deployments.json already has hooks");
        address weth = vm.parseJsonAddress(json, ".weth");
        address burner = vm.parseJsonAddress(json, ".burner.address");
        address keeper = vm.parseJsonAddress(json, ".burner.keeper");
        address treasury =
            vm.envOr("TREASURY", ILockerBeneficiary(vm.parseJsonAddress(json, ".dexes[1].locker")).defaultBeneficiary());
        uint256 pk = vm.envOr("PRIVATE_KEY", uint256(0));
        address sender = pk == 0 ? msg.sender : vm.addr(pk);

        // Checks before anything is sent.
        require(weth.code.length > 0, "no wrapped ETH at the address in deployments.json");
        require(burner.code.length > 0, "no burner at the address in deployments.json");
        require(treasury != address(0), "no platform wallet");
        require(keeper != address(0), "no keeper");

        if (pk == 0) vm.startBroadcast();
        else vm.startBroadcast(pk);
        Out memory o = _deploy(sender, weth, treasury, burner, keeper);
        vm.stopBroadcast();

        _check(o, sender, weth, treasury, burner, keeper);

        console2.log("owner       ", sender);
        console2.log("platform    ", treasury);
        console2.log("flywheel    ", burner);
        console2.log("keeper      ", keeper);
        console2.log("poolManager ", o.poolManager);
        console2.log("launcher    ", address(o.launcher));
        console2.log("hook        ", address(o.hook));
        console2.log("router      ", address(o.router));
        console2.log("locker      ", address(o.launcher.locker()));
        console2.log("firstBuyLock", address(o.launcher.creatorLock()));
        console2.log("coinFactory ", address(o.factory));
        console2.log("block       ", block.number);

        string memory entry = string.concat(
            '"hooks": {\n',
            _line("poolManager", o.poolManager),
            _line("launcher", address(o.launcher)),
            _line("hook", address(o.hook)),
            _line("router", address(o.router)),
            _line("locker", address(o.launcher.locker())),
            _line("firstBuyLock", address(o.launcher.creatorLock())),
            _line("coinFactory", address(o.factory)),
            '    "block": ',
            vm.toString(block.number),
            "\n  },\n",
            '  "tips": {'
        );
        string memory out = vm.replace(json, '"tips": {', entry);
        require(keccak256(bytes(out)) != keccak256(bytes(json)), "couldn't place hooks in deployments.json");
        vm.writeFile(DEPLOYMENTS, out);
    }

    function _deploy(address sender, address weth, address treasury, address burner, address keeper)
        internal
        returns (Out memory o)
    {
        o.poolManager = vm.envOr("POOL_MANAGER", address(0));
        if (o.poolManager == address(0)) o.poolManager = address(new PoolManager(sender));
        else require(o.poolManager.code.length > 0, "POOL_MANAGER has no code");

        o.launcher = new ChimiLauncher(IPoolManager(o.poolManager), IWETH(weth), sender);
        o.factory = new ChimiTokenFactory(address(o.launcher));
        o.router = new ChimiRouter(IPoolManager(o.poolManager), IWETH(weth), IChimiLauncher(address(o.launcher)));

        // A v4 hook's address says which calls it takes, so its address is searched for, not chosen. The next contract
        // this wallet creates is the one that will create the hook: search against that address, then create both.
        bytes memory hookArgs = abi.encode(
            IPoolManager(o.poolManager), address(o.launcher), address(o.launcher.locker()), treasury, burner, sender
        );
        address create2Addr = vm.computeCreateAddress(sender, vm.getNonce(sender));
        (address mined, bytes32 salt) =
            HookMiner.find(create2Addr, _hookFlags(), type(ChimiHook).creationCode, hookArgs);
        ChimiCreate2 create2 = new ChimiCreate2();
        require(address(create2) == create2Addr, "create2 deployer address mismatch");
        address hookAddr = create2.deploy(salt, abi.encodePacked(type(ChimiHook).creationCode, hookArgs));
        require(hookAddr == mined, "hook address mismatch");
        o.hook = ChimiHook(payable(hookAddr));

        o.launcher.setModules(o.hook, IChimiTokenFactory(address(o.factory)), IChimiRouter(address(o.router)));
        if (keeper != sender) o.hook.setKeeper(keeper);
    }

    function _hookFlags() internal pure returns (uint160) {
        return uint160(
            Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG
                | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG
                | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG
        );
    }

    /// @dev What it should have left behind.
    function _check(Out memory o, address sender, address weth, address treasury, address burner, address keeper)
        internal
        view
    {
        require(uint160(address(o.hook)) & Hooks.ALL_HOOK_MASK == _hookFlags(), "hook address flags");
        require(address(o.launcher.hook()) == address(o.hook), "launcher hook");
        require(address(o.launcher.factory()) == address(o.factory), "launcher coin factory");
        require(address(o.launcher.router()) == address(o.router), "launcher router");
        require(address(o.launcher.poolManager()) == o.poolManager, "launcher pool manager");
        require(address(o.launcher.weth()) == weth, "launcher wrapped ETH");
        require(o.launcher.owner() == sender, "launcher owner");
        require(o.launcher.creationFee() == 0, "creation fee");
        require(o.launcher.maxHolderRewardBps(true) == 7_000 && o.launcher.maxHolderRewardBps(false) == 8_000, "limits");
        require(o.hook.launcher() == address(o.launcher), "hook launcher");
        require(o.hook.locker() == address(o.launcher.locker()), "hook locker");
        require(address(o.hook.weth()) == weth, "hook wrapped ETH");
        require(o.hook.treasury() == treasury, "hook platform wallet");
        require(o.hook.flywheel() == burner, "hook flywheel");
        require(o.hook.keeper() == keeper, "hook keeper");
        require(o.hook.owner() == sender, "hook owner");
        require(o.hook.hookFeeBps() == 100 && o.hook.poolFee() == 10_000, "fees");
    }

    function _line(string memory key, address value) internal pure returns (string memory) {
        return string.concat('    "', key, '": "', vm.toString(value), '",\n');
    }
}
