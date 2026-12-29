// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ChimiFeeChoice} from "../script/ChimiFeeChoice.sol";
import {ChimiLaunchOptionsUpgrade} from "../script/ChimiLaunchOptionsUpgrade.sol";
import {ChimiBurner} from "../src/ChimiBurner.sol";
import {ChimiCoinV2, ChimiCoinCode} from "../src/ChimiCoinV2.sol";
import {ChimiHolderRewards, CoinRewards} from "../src/ChimiHolderRewards.sol";
import {ChimiPadV4} from "../src/ChimiPadV4.sol";
import {ChimiPadV5} from "../src/ChimiPadV5.sol";
import {MonLock} from "../src/MonLock.sol";

interface IRouterLOL {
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

interface IOwnedLOL {
    function owner() external view returns (address);
}

/// @notice The holders' share a creator picks, and anti-snipe, on the contracts live on GIWA Sepolia, on a fork. Until
///         deployments.json has `launchOptions`, it runs the upgrade (script/ChimiLaunchOptionsUpgrade.sol) as the
///         ProxyAdmin's owner first; after, it checks what was deployed. Uses GIWA's own WETH, routers and lockers.
///
///         FOUNDRY_PROFILE=deploy GIWA_RPC=https://sepolia-rpc.giwa.io forge test --match-contract ChimiLaunchOptionsLiveForkTest
///
///         (FOUNDRY_PROFILE=deploy because the live contracts are built with it; the code check fails under the default
///         profile's optimizer settings.)
///
///         Without GIWA_RPC every test here is skipped.
contract ChimiLaunchOptionsLiveForkTest is Test {
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;

    bool internal live;
    bool internal deployed;
    ChimiPadV5 internal pad;
    ChimiHolderRewards internal hub;
    ChimiBurner internal burner;
    MonLock internal locker;
    address internal router;
    uint24 internal fee;
    address internal weth;
    address internal keeper;
    address internal creatorLock;
    address internal coinCode;
    uint256 internal coinsBefore;
    address internal ownerBefore;

    // Fresh addresses: some of anvil's default accounts carry an EIP-7702 sweeper on GIWA Sepolia.
    address internal creator = makeAddr("lo-creator");
    address internal alice = makeAddr("lo-alice");
    address internal bob = makeAddr("lo-bob");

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
        hub = ChimiHolderRewards(vm.parseJsonAddress(json, ".holderRewards.address"));
        coinsBefore = ChimiPadV4(payable(p)).allTokensLength();
        ownerBefore = ChimiPadV4(payable(p)).owner();

        if (vm.keyExistsJson(json, ".launchOptions")) {
            deployed = true;
            coinCode = vm.parseJsonAddress(json, ".launchOptions.coinCode");
        } else {
            address admin = ChimiFeeChoice.proxyAdmin(p);
            vm.startPrank(IOwnedLOL(admin).owner());
            ChimiLaunchOptionsUpgrade.Addresses memory a =
                ChimiLaunchOptionsUpgrade.deploy(p, address(burner), creatorLock, address(hub));
            ChimiLaunchOptionsUpgrade.wire(a, p);
            vm.stopPrank();
            coinCode = a.coinCode;
        }
        pad = ChimiPadV5(payable(p));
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

    /// @dev `said` is what the router reports; `got` is what reached the buyer. The minimum is 2% under what the pool
    ///      says, as the site sets it.
    function _buy(address who, address token, uint256 ethIn) internal returns (uint256 said, uint256 got) {
        IRouterLOL.ExactInputSingleParams memory p = IRouterLOL.ExactInputSingleParams(weth, token, fee, who, ethIn, 0, 0);
        uint256 snap = vm.snapshotState();
        vm.prank(who);
        uint256 quoted = IRouterLOL(router).exactInputSingle{value: ethIn}(p);
        vm.revertToState(snap);
        p.amountOutMinimum = (quoted * 98) / 100;
        uint256 before = IERC20(token).balanceOf(who);
        vm.prank(who);
        said = IRouterLOL(router).exactInputSingle{value: ethIn}(p);
        got = IERC20(token).balanceOf(who) - before;
    }

    function test_live_pad_keeps_every_coin_and_setting() public onlyLive {
        assertEq(pad.allTokensLength(), coinsBefore);
        assertEq(pad.owner(), ownerBefore);
        assertEq(address(pad.COIN_CODE()), coinCode);
        assertGt(coinCode.code.length, 0);
        assertEq(address(pad.HOLDER_REWARDS()), address(hub));
        assertEq(address(pad.BURNER()), address(burner));
        assertEq(address(pad.CREATOR_LOCK()), creatorLock);
        assertEq(pad.stakingPool(), address(burner));
        assertEq(hub.PAD(), address(pad));
        assertEq(pad.maxHolderRewardBps(true), 7_000);
        assertEq(pad.maxHolderRewardBps(false), 8_000);
    }

    function test_live_deployed_code_is_this_build() public onlyLive {
        if (!deployed) vm.skip(true);
        address built = address(
            new ChimiPadV5(address(pad.QUOTE()), pad.quoteDecimals(), weth, address(burner), creatorLock, address(hub), coinCode)
        );
        assertEq(keccak256(built.code), keccak256(_implementation(address(pad)).code), "pad implementation");
        assertEq(keccak256(address(new ChimiCoinCode()).code), keccak256(coinCode.code), "coin code");
    }

    function test_live_a_picked_share_with_anti_snipe_from_launch_to_claim() public onlyLive {
        vm.prank(creator);
        (address token,) = pad.launchCoin{value: 0.01 ether}(ChimiPadV5.Launch("Live Options", "LOPT", true, 2_500, 60, 0, 0));
        ChimiCoinV2 coin = ChimiCoinV2(token);
        CoinRewards rewards = CoinRewards(payable(hub.rewardsOf(token)));
        uint256 positionId = pad.getPool(token).positionId;
        (, uint16 creatorBps) = locker.creatorSplits(positionId);
        (, uint16 stakerBps) = locker.stakerSplits(positionId);
        assertEq(creatorBps, 4_500);
        assertEq(stakerBps, 500);
        (,, uint16 burnBps) = rewards.config();
        assertEq(burnBps, 2_857);

        // The creator's first buy came whole; a buy in the launch's block keeps 1%, with the site's minimum set.
        assertGt(coin.balanceOf(creator), 0);
        assertEq(coin.antiSnipeBurned(), 0);
        (uint256 said, uint256 got) = _buy(alice, token, 0.5 ether);
        assertEq(got, said - (said * 9_900) / 10_000);
        assertEq(coin.balanceOf(DEAD), said - got);

        // After the fall a buy keeps everything, and selling was never cut.
        vm.warp(block.timestamp + 60);
        (said, got) = _buy(bob, token, 0.25 ether);
        assertEq(got, said);
        assertEq(coin.antiSnipeBps(), 0);

        // The fees: 35% of the ETH side to the coin's rewards, which shares it (GIWA's WETH unwraps into the clone).
        (uint256 a0, uint256 a1) = locker.collectFees(positionId);
        uint256 wethFee = token < weth ? a1 : a0;
        assertGt(wethFee, 0);
        uint256 leg = (wethFee * 3_500) / 10_000;
        assertEq(IERC20(weth).balanceOf(address(rewards)), leg, "35% to the coin's rewards");
        (uint256 toHolders, uint256 toBurner) = rewards.share();
        assertEq(toBurner, (leg * 2_857) / 10_000);
        assertEq(toHolders, leg - toBurner);

        uint256 owed = coin.rewardsOf(bob);
        assertGt(owed, 0);
        uint256 before = bob.balance;
        coin.claimRewards(bob);
        assertEq(bob.balance - before, owed);
        assertEq(coin.rewardsOf(DEAD), 0);

        vm.prank(keeper);
        (uint256 spent, uint256 out) = burner.burnCoin(token, type(uint256).max, 0);
        assertEq(spent, toBurner);
        assertGt(out, 0);
    }

    function test_live_the_older_launch_functions_still_work() public onlyLive {
        ChimiPadV4 v4 = ChimiPadV4(payable(address(pad)));
        vm.startPrank(creator);
        address both = v4.launch{value: 0.01 ether}("Old Boxes", "OBX", true, true);
        address plain = v4.createTokenWithEth{value: 0.01 ether}("Old Way", "OLDW", false);
        (address snipeOnly,) = pad.launchCoin(ChimiPadV5.Launch("Guard Only", "GRD", false, 0, 30, 0, 0));
        vm.stopPrank();
        (, uint16 creatorBps) = locker.creatorSplits(pad.getPool(both).positionId);
        assertEq(creatorBps, 6_000);
        assertEq(ChimiCoinV2(both).ANTI_SNIPE_SECONDS(), 0);
        (, creatorBps) = locker.creatorSplits(pad.getPool(plain).positionId);
        assertEq(creatorBps, 8_000);
        assertEq(hub.rewardsOf(plain), address(0));
        (, creatorBps) = locker.creatorSplits(pad.getPool(snipeOnly).positionId);
        assertEq(creatorBps, 8_000);
        assertEq(hub.rewardsOf(snipeOnly), address(0));
        assertEq(ChimiCoinV2(snipeOnly).antiSnipeBps(), 9_900);
    }
}
