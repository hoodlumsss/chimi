// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ChimiFeeChoice} from "../script/ChimiFeeChoice.sol";
import {ChimiHolderRewardsUpgrade} from "../script/ChimiHolderRewardsUpgrade.sol";
import {ChimiBurner} from "../src/ChimiBurner.sol";
import {ChimiCoin} from "../src/ChimiCoin.sol";
import {ChimiHolderRewards, CoinRewards} from "../src/ChimiHolderRewards.sol";
import {ChimiPadV3} from "../src/ChimiPadV3.sol";
import {ChimiPadV4} from "../src/ChimiPadV4.sol";
import {MonLock} from "../src/MonLock.sol";

interface IRouterHRL {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

interface IOwnedHRL {
    function owner() external view returns (address);
}

/// @notice Rewards to holders on the contracts live on GIWA Sepolia, on a fork. Until deployments.json has
///         `holderRewards`, it runs the upgrade (script/ChimiHolderRewardsUpgrade.sol) as the ProxyAdmin's owner
///         first; after, it checks what was deployed. Uses GIWA's own WETH (the OP Stack predeploy), so the unwrap
///         into a CoinRewards clone is tried for real.
///
///         FOUNDRY_PROFILE=deploy GIWA_RPC=https://sepolia-rpc.giwa.io forge test --match-contract ChimiHolderRewardsLiveForkTest
///
///         (FOUNDRY_PROFILE=deploy because the live contracts were built with it; the code check fails under the default
///         profile's optimizer settings.)
///
///         Without GIWA_RPC every test here is skipped.
contract ChimiHolderRewardsLiveForkTest is Test {
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;

    bool internal live;
    bool internal deployed;
    ChimiPadV4 internal pad;
    ChimiHolderRewards internal hub;
    ChimiBurner internal burner;
    MonLock internal locker;
    address internal router;
    uint24 internal fee;
    address internal weth;
    address internal keeper;
    address internal creatorLock;
    address internal padImplBefore;
    uint256 internal coinsBefore;
    /// True once the pad has been upgraded past V4 (deployments.json has `launchOptions`): its code is then checked by
    /// ChimiLaunchOptionsLive.t.sol, not here.
    bool internal padUpgradedSince;

    // Fresh addresses: some of anvil's default accounts carry an EIP-7702 sweeper on GIWA Sepolia.
    address internal creator = makeAddr("hr-creator");
    address internal alice = makeAddr("hr-alice");
    address internal bob = makeAddr("hr-bob");

    function setUp() public {
        string memory rpc = vm.envOr("GIWA_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        string memory json = vm.readFile("./../web/public/deployments.json");
        assertEq(vm.parseJsonUint(json, ".chainId"), block.chainid);
        address p = vm.parseJsonAddress(json, ".factory");
        weth = vm.parseJsonAddress(json, ".weth");
        burner = ChimiBurner(payable(vm.parseJsonAddress(json, ".burner.address")));
        keeper = vm.parseJsonAddress(json, ".burner.keeper");
        creatorLock = vm.parseJsonAddress(json, ".creatorLock.address");
        coinsBefore = ChimiPadV3(payable(p)).allTokensLength();
        padImplBefore = _implementation(p);
        padUpgradedSince = vm.keyExistsJson(json, ".launchOptions");

        if (vm.keyExistsJson(json, ".holderRewards")) {
            deployed = true;
            hub = ChimiHolderRewards(vm.parseJsonAddress(json, ".holderRewards.address"));
        } else {
            address admin = ChimiFeeChoice.proxyAdmin(p);
            vm.startPrank(IOwnedHRL(admin).owner());
            ChimiHolderRewardsUpgrade.Addresses memory a = ChimiHolderRewardsUpgrade.deploy(p, address(burner), creatorLock);
            ChimiHolderRewardsUpgrade.wire(a, p);
            vm.stopPrank();
            hub = ChimiHolderRewards(a.holderRewards);
        }
        pad = ChimiPadV4(payable(p));
        locker = MonLock(payable(pad.lpLocker()));
        router = pad.swapRouter();
        fee = pad.poolFee();
        vm.deal(creator, 10 ether);
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
        live = true;
    }

    modifier onlyLive() {
        if (!live) vm.skip(true);
        _;
    }

    function _implementation(address proxy) internal view returns (address) {
        bytes32 slot = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
        return address(uint160(uint256(vm.load(proxy, slot))));
    }

    function _buy(address who, address token, uint256 ethIn) internal returns (uint256 out) {
        vm.prank(who);
        out = IRouterHRL(router).exactInputSingle{value: ethIn}(IRouterHRL.ExactInputSingleParams(weth, token, fee, who, ethIn, 0, 0));
    }

    function test_live_pad_keeps_every_coin_and_setting() public onlyLive {
        assertEq(pad.allTokensLength(), coinsBefore);
        assertEq(address(pad.HOLDER_REWARDS()), address(hub));
        assertEq(address(pad.BURNER()), address(burner));
        assertEq(address(pad.CREATOR_LOCK()), creatorLock);
        assertEq(pad.stakingPool(), address(burner));
        assertEq(hub.PAD(), address(pad));
        assertEq(hub.WETH(), weth);
    }

    function test_live_deployed_code_is_this_build() public onlyLive {
        if (!deployed) vm.skip(true);
        if (!padUpgradedSince) {
            ChimiPadV3 v3 = ChimiPadV3(payable(address(pad)));
            address built = address(
                new ChimiPadV4(address(v3.QUOTE()), v3.quoteDecimals(), weth, address(burner), creatorLock, address(hub))
            );
            assertEq(keccak256(built.code), keccak256(padImplBefore.code), "pad implementation");
        }
        vm.prank(address(hub));
        CoinRewards impl = new CoinRewards(weth);
        assertEq(keccak256(address(impl).code), keccak256(hub.COIN_REWARDS_IMPL().code), "coin rewards");
    }

    function test_live_launch_with_both_choices_shares_fees_and_holders_claim_eth() public onlyLive {
        vm.prank(creator);
        address token = pad.launch{value: 0.01 ether}("Live Rewards", "LRW", true, true);
        ChimiCoin coin = ChimiCoin(token);
        CoinRewards rewards = CoinRewards(payable(hub.rewardsOf(token)));
        address coinBurner = burner.burnerOf(token);
        assertTrue(address(rewards) != address(0) && coinBurner != address(0));
        assertTrue(coin.excluded(pad.getPool(token).uniPool));

        _buy(alice, token, 0.5 ether);
        _buy(bob, token, 0.25 ether);
        (uint256 a0, uint256 a1) = locker.collectFees(pad.getPool(token).positionId);
        uint256 wethFee = token < weth ? a1 : a0;
        assertGt(wethFee, 0);
        assertEq(IERC20(weth).balanceOf(address(rewards)), (wethFee * 2_000) / 10_000, "20% to the coin's rewards");

        // The real WETH unwraps into the clone (its 2,300-gas send has to be enough).
        (uint256 toHolders, uint256 toBurner) = rewards.share();
        assertGt(toHolders, 0);
        assertEq(toBurner, ((wethFee * 2_000) / 10_000) / 2);
        assertEq(coin.totalRewardsDistributed(), toHolders);

        uint256 owed = coin.rewardsOf(alice);
        assertGt(owed, 0);
        uint256 before = alice.balance;
        coin.claimRewards(alice);
        assertEq(alice.balance - before, owed);

        vm.prank(keeper);
        (uint256 spent, uint256 out) = burner.burnCoin(token, type(uint256).max, 0);
        assertEq(spent, toBurner);
        assertGt(out, 0);
    }

    function test_live_launch_with_holders_alone_and_v3s_launch_still_work() public onlyLive {
        vm.startPrank(creator);
        address h = pad.launch{value: 0.01 ether}("Holders Only", "HLD", false, true);
        address old = pad.createTokenWithEth{value: 0.01 ether}("Old Way", "OLDW", true);
        vm.stopPrank();
        assertTrue(hub.rewardsOf(h) != address(0));
        assertEq(burner.burnerOf(h), address(0));
        assertEq(hub.rewardsOf(old), address(0));
        assertTrue(burner.burnerOf(old) != address(0));
        (, uint16 creatorBps) = locker.creatorSplits(pad.getPool(h).positionId);
        assertEq(creatorBps, 7_000);
    }
}
