// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ProxyAdmin} from "@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol";
import {ITransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import {ChimiMainnet} from "../script/ChimiMainnet.sol";
import {ChimiFeeChoice} from "../script/ChimiFeeChoice.sol";
import {ChimiLaunchOptionsUpgrade} from "../script/ChimiLaunchOptionsUpgrade.sol";
import {WETH9} from "../script/testnet/WETH9.sol";
import {ChimiBurner} from "../src/ChimiBurner.sol";
import {ChimiCoin} from "../src/ChimiCoin.sol";
import {ChimiCoinV2, ChimiCoinCode} from "../src/ChimiCoinV2.sol";
import {ChimiCreatorLock} from "../src/ChimiCreatorLock.sol";
import {ChimiHolderRewards, CoinRewards} from "../src/ChimiHolderRewards.sol";
import {ChimiPadV4} from "../src/ChimiPadV4.sol";
import {ChimiPadV5} from "../src/ChimiPadV5.sol";
import {LaunchToken18} from "../src/LaunchToken18.sol";
import {MonLock} from "../src/MonLock.sol";
import {EthPaid} from "./EthPaid.sol";

interface IRouterLO {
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

/// @notice ChimiPadV5: the holders' share a creator picks and the anti-snipe fall (ChimiCoinV2), on a stack built the
///         mainnet way (script/ChimiMainnet.sol), plus the upgrade the live GIWA Sepolia pad gets from V4
///         (script/ChimiLaunchOptionsUpgrade.sol).
contract ChimiLaunchOptionsTest is Test, EthPaid {
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint24 internal constant FEE = 20_000;
    uint256 internal constant SUPPLY = 1_000_000_000e18;
    /// @dev The time every test starts at. A constant, because with the IR pipeline a `block.timestamp` read into a
    ///      local is read again after a warp.
    uint256 internal constant T0 = 1_800_000_000;

    address internal platform = makeAddr("platform");
    address internal keeper = makeAddr("keeper");
    address internal creator = makeAddr("creator");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal stranger = makeAddr("stranger");

    ChimiMainnet.Stack internal s;
    ChimiMainnet.Burns internal b;
    ChimiPadV5 internal pad;
    ChimiHolderRewards internal hub;
    ChimiBurner internal burner;
    MonLock internal locker;

    function setUp() public {
        vm.etch(WETH, address(new WETH9()).code);
        vm.deal(creator, 1_000 ether);
        vm.deal(alice, 1_000 ether);
        vm.deal(bob, 1_000 ether);
        vm.deal(stranger, 1_000 ether);
        vm.warp(T0);
        s = ChimiMainnet.deployStack(_params());
        address chimi = ChimiMainnet.launchChimi(s, "Chimi", "CHIMI", 0);
        b = ChimiMainnet.deployBurns(s, WETH, chimi, s.swapRouter02, FEE, keeper, address(this));
        ChimiMainnet.wireBurns(s, b, platform);
        pad = ChimiPadV5(payable(s.pad));
        hub = ChimiHolderRewards(b.holderRewards);
        burner = ChimiBurner(payable(b.burner));
        locker = MonLock(payable(s.locker));
    }

    function _params() internal view returns (ChimiMainnet.Params memory) {
        return ChimiMainnet.Params({
            owner: address(this),
            platform: platform,
            weth: WETH,
            lockDuration: uint64(100 * 365 days),
            creationFee: 0,
            launchVirtualQuote: 1_180_308_761_395_051_186
        });
    }

    // ─── helpers ──────────────────────────────────────────────────────────────────────────────────────────────

    function _opts(bool burnOwn, uint16 holderBps, uint32 snipe) internal pure returns (ChimiPadV5.Launch memory) {
        return ChimiPadV5.Launch("Coin", "COIN", burnOwn, holderBps, snipe, 0, 0);
    }

    function _launch(bool burnOwn, uint16 holderBps, uint32 snipe, uint256 firstBuy) internal returns (address token) {
        vm.prank(creator);
        (token,) = pad.launchCoin{value: firstBuy}(_opts(burnOwn, holderBps, snipe));
    }

    /// @dev Buys with ETH. `said` is what the router reports; `got` is what reached the buyer.
    function _buy(address who, address token, uint256 ethIn) internal returns (uint256 said, uint256 got) {
        uint256 before = IERC20(token).balanceOf(who);
        vm.prank(who);
        said = IRouterLO(s.swapRouter02).exactInputSingle{value: ethIn}(
            IRouterLO.ExactInputSingleParams(WETH, token, FEE, who, ethIn, 0, 0)
        );
        got = IERC20(token).balanceOf(who) - before;
    }

    function _sell(address who, address token, uint256 amount) internal returns (uint256 out) {
        vm.startPrank(who);
        IERC20(token).approve(s.swapRouter02, amount);
        out = IRouterLO(s.swapRouter02).exactInputSingle(IRouterLO.ExactInputSingleParams(token, WETH, FEE, who, amount, 0, 0));
        vm.stopPrank();
    }

    /// @dev Sweeps the coin's fees out of its position. Returns the ETH side.
    function _sweep(address token) internal returns (uint256 wethFee) {
        uint256 positionId = pad.getPool(token).positionId;
        _mark(creator, platform);
        vm.prank(stranger);
        (uint256 a0, uint256 a1) = locker.collectFees(positionId);
        wethFee = token < WETH ? a1 : a0;
    }

    function _legs(address token)
        internal
        view
        returns (address backing, uint16 backingBps, address staker, uint16 stakerBps, uint16 creatorBps)
    {
        uint256 positionId = pad.getPool(token).positionId;
        (,,, backing, backingBps) = locker.locks(positionId);
        (staker, stakerBps) = locker.stakerSplits(positionId);
        (, creatorBps) = locker.creatorSplits(positionId);
    }

    /// @dev The coin's count of system-held coins must equal what the system addresses really hold.
    function _assertExcludedSupply(address token) internal view {
        ChimiCoinV2 coin = ChimiCoinV2(token);
        uint256 held = coin.balanceOf(address(pad)) + coin.balanceOf(DEAD) + coin.balanceOf(address(locker))
            + coin.balanceOf(b.creatorLock) + coin.balanceOf(coin.pool());
        assertEq(coin.excludedSupply(), held, "excluded supply");
    }

    // ─── the holders' share ───────────────────────────────────────────────────────────────────────────────────

    function test_a_picked_share_comes_out_of_the_creators_side_only() public {
        address token = _launch(true, 2_500, 0, 0);
        address rewards = hub.rewardsOf(token);
        address coinBurner = burner.burnerOf(token);
        (address backing, uint16 backingBps, address staker, uint16 stakerBps, uint16 creatorBps) = _legs(token);
        assertEq(backing, rewards, "the leg goes to the coin's rewards");
        assertEq(backingBps, 3_500, "25% holders and 10% burn together");
        assertEq(staker, address(burner));
        assertEq(stakerBps, 500, "CHIMI burn");
        assertEq(creatorBps, 4_500, "creator keeps what is left of 80%");
        (address c, address br, uint16 burnBps) = CoinRewards(payable(rewards)).config();
        assertEq(c, token);
        assertEq(br, coinBurner);
        assertEq(burnBps, 2_857, "the burn's part of the leg: 10 of 35, to the nearest basis point");

        // Real fees: a 1 ETH buy, half sold back, swept, shared.
        (, uint256 bought) = _buy(alice, token, 1 ether);
        _sell(alice, token, bought / 2);
        uint256 wethFee = _sweep(token);
        uint256 leg = (wethFee * 3_500) / 10_000;
        assertEq(IERC20(WETH).balanceOf(rewards), leg, "the leg reached the coin's rewards");
        assertEq(_ethPaid(creator), (wethFee * 4_500) / 10_000, "creator 45%");
        assertEq(_ethPaid(platform), wethFee - leg - (wethFee * 4_500) / 10_000 - (wethFee * 500) / 10_000, "platform 15%");

        (uint256 toHolders, uint256 toBurner) = CoinRewards(payable(rewards)).share();
        assertEq(toBurner, (leg * 2_857) / 10_000, "burn");
        assertEq(toHolders, leg - toBurner, "holders");
        // Against the whole fee: 25% and 10%, to within the rounding of the burn's part.
        assertApproxEqRel(toHolders, (wethFee * 2_500) / 10_000, 0.0001e18, "holders 25% of the fees");
        assertApproxEqRel(toBurner, (wethFee * 1_000) / 10_000, 0.0001e18, "burn 10% of the fees");
        assertEq(ChimiCoinV2(token).totalRewardsDistributed(), toHolders);
        assertApproxEqAbs(ChimiCoinV2(token).rewardsOf(alice), toHolders, 1, "the only holder earns it all");
    }

    function test_holders_can_have_the_creators_whole_side() public {
        // With the burn: 70% holders, 10% burn, nothing for the creator.
        address withBurn = _launch(true, 7_000, 0, 0);
        (, uint16 backingBps,, uint16 stakerBps, uint16 creatorBps) = _legs(withBurn);
        assertEq(backingBps, 8_000);
        assertEq(stakerBps, 500);
        assertEq(creatorBps, 0, "creator keeps nothing");
        (,, uint16 burnBps) = CoinRewards(payable(hub.rewardsOf(withBurn))).config();
        assertEq(burnBps, 1_250, "10 of 80");

        // Without it: 80% holders.
        vm.prank(creator);
        (address noBurn,) = pad.launchCoin(ChimiPadV5.Launch("All", "ALL", false, 8_000, 0, 0, 0));
        (, backingBps,, stakerBps, creatorBps) = _legs(noBurn);
        assertEq(backingBps, 8_000);
        assertEq(creatorBps, 0);
        (, address br, uint16 none) = CoinRewards(payable(hub.rewardsOf(noBurn))).config();
        assertEq(br, address(0));
        assertEq(none, 0);

        // The fees: the creator is paid nothing, the platform its 15%, the holders 80%.
        (, uint256 bought) = _buy(alice, noBurn, 1 ether);
        _sell(alice, noBurn, bought / 2);
        uint256 wethFee = _sweep(noBurn);
        assertEq(_ethPaid(creator), 0, "creator");
        assertEq(_ethPaid(platform), wethFee - (wethFee * 8_000) / 10_000 - (wethFee * 500) / 10_000, "platform 15%");
        (uint256 toHolders, uint256 toBurner) = CoinRewards(payable(hub.rewardsOf(noBurn))).share();
        assertEq(toHolders, (wethFee * 8_000) / 10_000, "holders 80%");
        assertEq(toBurner, 0);
    }

    function test_more_than_the_creators_side_is_refused() public {
        assertEq(pad.maxHolderRewardBps(true), 7_000);
        assertEq(pad.maxHolderRewardBps(false), 8_000);
        vm.startPrank(creator);
        vm.expectRevert(bytes("holder share"));
        pad.launchCoin(_opts(true, 7_001, 0));
        vm.expectRevert(bytes("holder share"));
        pad.launchCoin(_opts(false, 8_001, 0));
        vm.expectRevert(bytes("holder share"));
        pad.launchCoin(_opts(false, type(uint16).max, 0));
        vm.stopPrank();
        assertEq(pad.allTokensLength(), 1, "only CHIMI exists");
    }

    function test_no_share_and_no_fall_is_the_plain_coin_and_the_old_split() public {
        address plain = _launch(false, 0, 0, 0);
        assertEq(plain.code, _plainCode(plain), "LaunchToken18");
        assertEq(hub.rewardsOf(plain), address(0));
        (address backing, uint16 backingBps,, uint16 stakerBps, uint16 creatorBps) = _legs(plain);
        assertEq(backing, address(0));
        assertEq(backingBps, 0);
        assertEq(stakerBps, 500);
        assertEq(creatorBps, 8_000);

        address burns = _launch(true, 0, 0, 0);
        assertEq(burns.code, _plainCode(burns), "LaunchToken18");
        (backing, backingBps,, stakerBps, creatorBps) = _legs(burns);
        assertEq(backing, burner.burnerOf(burns), "the leg is the coin's burner");
        assertEq(backingBps, 1_000);
        assertEq(creatorBps, 7_000);
    }

    /// @dev What a LaunchToken18 at `token` runs: its constructor arguments aren't in the runtime code.
    function _plainCode(address) internal returns (bytes memory) {
        return address(new LaunchToken18("x", "X", address(this))).code;
    }

    function test_v4s_box_is_a_ten_percent_share() public {
        vm.prank(creator);
        address token = ChimiPadV4(payable(address(pad))).launch("Box", "BOX", true, true);
        (, uint16 backingBps,, uint16 stakerBps, uint16 creatorBps) = _legs(token);
        assertEq(backingBps, 2_000);
        assertEq(stakerBps, 500);
        assertEq(creatorBps, 6_000);
        (,, uint16 burnBps) = CoinRewards(payable(hub.rewardsOf(token))).config();
        assertEq(burnBps, 5_000);
        assertEq(ChimiCoinV2(token).ANTI_SNIPE_SECONDS(), 0);
        assertEq(ChimiCoinV2(token).antiSnipeBps(), 0);
        assertTrue(ChimiCoinV2(token).launchFinished());
    }

    function test_the_choices_dont_carry_over_to_the_next_launch() public {
        _launch(true, 5_000, 300, 0);
        address next = _launch(false, 0, 0, 0);
        assertEq(next.code, _plainCode(next));
        (, uint16 backingBps,,, uint16 creatorBps) = _legs(next);
        assertEq(backingBps, 0);
        assertEq(creatorBps, 8_000);
    }

    function testFuzz_any_share_leaves_the_platform_and_chimi_alone(bool burnOwn, uint16 holderBps, uint32 snipe) public {
        holderBps = uint16(bound(holderBps, 0, pad.maxHolderRewardBps(burnOwn)));
        snipe = uint32(bound(snipe, 0, 30 minutes));
        address token = _launch(burnOwn, holderBps, snipe, 0);
        uint16 burnBps = burnOwn ? 1_000 : 0;
        (, uint16 backingBps,, uint16 stakerBps, uint16 creatorBps) = _legs(token);
        assertEq(stakerBps, 500, "CHIMI burn");
        assertEq(backingBps, holderBps + burnBps, "holders and burn");
        assertEq(creatorBps, 8_000 - holderBps - burnBps, "creator");
        assertEq(uint256(10_000) - creatorBps - stakerBps - backingBps, 1_500, "platform");
        address rewards = hub.rewardsOf(token);
        assertEq(rewards != address(0), holderBps > 0);
        if (holderBps > 0) {
            (,, uint16 part) = CoinRewards(payable(rewards)).config();
            // The burn's share of the fees, as the leg pays it, is 10% to the nearest basis point: what the site shows.
            assertEq((uint256(backingBps) * part + 5_000) / 10_000, burnBps);
        }
    }

    // ─── anti-snipe ───────────────────────────────────────────────────────────────────────────────────────────

    function test_a_buy_in_the_launchs_block_keeps_one_percent() public {
        address token = _launch(false, 0, 600, 0);
        ChimiCoinV2 coin = ChimiCoinV2(token);
        assertEq(coin.ANTI_SNIPE_SECONDS(), 600);
        assertEq(coin.antiSnipeStart(), T0);
        assertEq(coin.antiSnipeEnd(), T0 + 600);
        assertEq(coin.antiSnipeBps(), 9_900);

        uint256 deadBefore = coin.balanceOf(DEAD);
        (uint256 said, uint256 got) = _buy(alice, token, 1 ether);
        uint256 burned = (said * 9_900) / 10_000;
        assertEq(got, said - burned, "the buyer keeps 1%");
        assertEq(coin.balanceOf(DEAD) - deadBefore, burned, "the rest is burned");
        assertEq(coin.antiSnipeBurned(), burned);
        _assertExcludedSupply(token);
    }

    function test_the_cut_falls_in_a_straight_line_to_nothing() public {
        address token = _launch(false, 0, 600, 0);
        ChimiCoinV2 coin = ChimiCoinV2(token);
        uint256 start = T0;

        vm.warp(start + 150);
        assertEq(coin.antiSnipeBps(), 7_425, "three quarters left");
        vm.warp(start + 300);
        assertEq(coin.antiSnipeBps(), 4_950, "half way");
        (uint256 said, uint256 got) = _buy(alice, token, 0.1 ether);
        assertEq(got, said - (said * 4_950) / 10_000);

        vm.warp(start + 599);
        assertEq(coin.antiSnipeBps(), 16, "one second left");
        vm.warp(start + 600);
        assertEq(coin.antiSnipeBps(), 0, "over");
        uint256 burnedSoFar = coin.antiSnipeBurned();
        (said, got) = _buy(bob, token, 0.1 ether);
        assertEq(got, said, "a buy after the fall keeps everything");
        vm.warp(start + 365 days);
        (said, got) = _buy(bob, token, 0.1 ether);
        assertEq(got, said);
        assertEq(coin.antiSnipeBurned(), burnedSoFar, "nothing more is ever burned");
        _assertExcludedSupply(token);
    }

    function test_the_creators_first_buy_is_never_cut() public {
        address token = _launch(false, 0, 1_800, 1 ether);
        ChimiCoinV2 coin = ChimiCoinV2(token);
        assertGt(coin.balanceOf(creator), 0);
        assertEq(coin.balanceOf(DEAD), 0, "nothing burned");
        assertEq(coin.antiSnipeBurned(), 0);
        assertEq(coin.balanceOf(creator) + coin.balanceOf(coin.pool()) + coin.balanceOf(platform), SUPPLY, "all of it is the creator's or the pool's");

        // And a locked first buy lands whole in the creator lock.
        vm.prank(creator);
        (address locked, uint256 lockId) =
            pad.launchCoin{value: 1 ether}(ChimiPadV5.Launch("Lock", "LOCK", true, 1_000, 1_800, 30 days, 0));
        assertEq(ChimiCoinV2(locked).antiSnipeBurned(), 0);
        uint256 amount = ChimiCreatorLock(b.creatorLock).getLock(lockId).amount;
        assertEq(IERC20(locked).balanceOf(b.creatorLock), amount);
        assertGt(amount, 0);
        assertEq(ChimiCoinV2(locked).antiSnipeBps(), 9_900, "the fall starts once the first buy is in");
    }

    function test_sells_and_wallet_transfers_are_never_cut() public {
        address token = _launch(false, 0, 600, 1 ether);
        ChimiCoinV2 coin = ChimiCoinV2(token);
        uint256 has = coin.balanceOf(creator);
        assertEq(coin.antiSnipeBps(), 9_900);

        // Wallet to wallet, mid-fall: all of it arrives.
        vm.prank(creator);
        coin.transfer(alice, has / 2);
        assertEq(coin.balanceOf(alice), has / 2);

        // A sell, mid-fall: the pool takes all of it and pays ETH as usual.
        uint256 poolBefore = coin.balanceOf(coin.pool());
        uint256 out = _sell(alice, token, has / 2);
        assertGt(out, 0);
        assertEq(coin.balanceOf(coin.pool()) - poolBefore, has / 2);
        assertEq(coin.antiSnipeBurned(), 0);
    }

    function test_fees_are_swept_and_shared_during_the_fall() public {
        address token = _launch(true, 2_000, 1_800, 1 ether);
        ChimiCoinV2 coin = ChimiCoinV2(token);
        _buy(alice, token, 1 ether);
        vm.prank(creator);
        coin.approve(s.swapRouter02, type(uint256).max);
        _sell(creator, token, coin.balanceOf(creator) / 2);
        assertGt(coin.antiSnipeBps(), 0, "still falling");

        // The locker is a system address: its sweep isn't cut, and the coin side of the fees is burned as always.
        uint256 burnedByFall = coin.antiSnipeBurned();
        uint256 wethFee = _sweep(token);
        assertGt(wethFee, 0);
        assertEq(coin.antiSnipeBurned(), burnedByFall, "the sweep is not a buy");
        assertEq(coin.balanceOf(address(locker)), 0);
        (uint256 toHolders,) = CoinRewards(payable(hub.rewardsOf(token))).share();
        assertGt(toHolders, 0);
        _assertExcludedSupply(token);

        // Holders: the creator and alice, by what they hold after the cut.
        uint256 c = coin.rewardsOf(creator);
        uint256 a = coin.rewardsOf(alice);
        assertApproxEqAbs(c + a, toHolders, 2);
        assertApproxEqRel(c * coin.balanceOf(alice), a * coin.balanceOf(creator), 0.000001e18, "by balance");
        assertEq(coin.rewardsOf(DEAD), 0, "burned coins earn nothing");
    }

    function test_the_keepers_burn_buys_during_the_fall() public {
        address token = _launch(true, 1_000, 1_800, 0);
        (, uint256 got) = _buy(alice, token, 1 ether);
        _sell(alice, token, got);
        _sweep(token);
        CoinRewards(payable(hub.rewardsOf(token))).share();
        uint256 deadBefore = IERC20(token).balanceOf(DEAD);
        uint256 burnedByFall = ChimiCoinV2(token).antiSnipeBurned();
        vm.prank(keeper);
        burner.burnCoin(token, type(uint256).max, 0);
        assertGt(IERC20(token).balanceOf(DEAD), deadBefore, "bought and burned");
        assertEq(ChimiCoinV2(token).antiSnipeBurned(), burnedByFall, "a buy for the burn address isn't cut on the way");
    }

    function test_anti_snipe_alone_is_the_plain_split_with_a_coin_that_falls() public {
        address token = _launch(false, 0, 30, 0);
        (address backing, uint16 backingBps,, uint16 stakerBps, uint16 creatorBps) = _legs(token);
        assertEq(backing, address(0));
        assertEq(backingBps, 0);
        assertEq(stakerBps, 500);
        assertEq(creatorBps, 8_000);
        assertEq(hub.rewardsOf(token), address(0), "no rewards contract");
        assertEq(ChimiCoinV2(token).antiSnipeBps(), 9_900);
        assertTrue(ChimiCoinV2(token).excluded(ChimiCoinV2(token).pool()));
    }

    function test_the_fall_is_thirty_minutes_at_most() public {
        address token = _launch(false, 0, 30 minutes, 0);
        assertEq(ChimiCoinV2(token).ANTI_SNIPE_SECONDS(), 30 minutes);
        vm.prank(creator);
        vm.expectRevert();
        pad.launchCoin(_opts(false, 0, 30 minutes + 1));
        vm.prank(creator);
        vm.expectRevert();
        pad.launchCoin(_opts(true, 1_000, type(uint32).max));
    }

    function test_the_launch_events_say_what_was_chosen() public {
        vm.recordLogs();
        address token = _launch(true, 3_000, 45, 0);
        address rewards = hub.rewardsOf(token);
        bool sawHolders;
        bool sawSnipe;
        bool sawStart;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            bytes32 sig = logs[i].topics[0];
            if (sig == keccak256("HolderRewardsChoice(address,address,uint16,uint16)")) {
                (address r, uint16 holderBps, uint16 burnBps) = abi.decode(logs[i].data, (address, uint16, uint16));
                assertEq(r, rewards);
                assertEq(holderBps, 3_000);
                assertEq(burnBps, 1_000);
                sawHolders = true;
            } else if (sig == keccak256("AntiSnipeChoice(address,uint32)")) {
                assertEq(address(uint160(uint256(logs[i].topics[1]))), token);
                assertEq(abi.decode(logs[i].data, (uint32)), 45);
                sawSnipe = true;
            } else if (sig == keccak256("AntiSnipeStarted(uint40,uint32)")) {
                assertEq(logs[i].emitter, token);
                sawStart = true;
            }
        }
        assertTrue(sawHolders && sawSnipe && sawStart);
    }

    function test_only_the_pad_finishes_a_launch_and_only_once() public {
        address token = _launch(false, 0, 60, 0);
        vm.expectRevert(ChimiCoinV2.NotPad.selector);
        ChimiCoinV2(token).finishLaunch(alice);
        vm.prank(address(pad));
        vm.expectRevert(ChimiCoinV2.LaunchFinished.selector);
        ChimiCoinV2(token).finishLaunch(alice);
    }

    function test_coins_sent_to_a_system_address_reach_no_buyer() public {
        address token = _launch(false, 0, 600, 0);
        ChimiCoinV2 coin = ChimiCoinV2(token);
        // A buy made out to the burn address isn't cut, and is burned all the same.
        vm.prank(alice);
        uint256 said = IRouterLO(s.swapRouter02).exactInputSingle{value: 0.1 ether}(
            IRouterLO.ExactInputSingleParams(WETH, token, FEE, DEAD, 0.1 ether, 0, 0)
        );
        assertEq(coin.balanceOf(DEAD), said);
        assertEq(coin.antiSnipeBurned(), 0);
        // One made out to the router and swept on to the buyer is cut on the way out of the pool.
        vm.prank(alice);
        said = IRouterLO(s.swapRouter02).exactInputSingle{value: 0.1 ether}(
            IRouterLO.ExactInputSingleParams(WETH, token, FEE, s.swapRouter02, 0.1 ether, 0, 0)
        );
        assertEq(coin.balanceOf(s.swapRouter02), said - (said * 9_900) / 10_000);
        _assertExcludedSupply(token);
    }

    // ─── the upgrade ──────────────────────────────────────────────────────────────────────────────────────────

    function test_upgrade_from_v4_keeps_every_coin_and_setting() public {
        // Put the pad back on V4, as the live one is, and launch its kinds of coin.
        address v4Impl = address(new ChimiPadV4(WETH, 18, WETH, b.burner, b.creatorLock, b.holderRewards));
        ProxyAdmin admin = ProxyAdmin(ChimiFeeChoice.proxyAdmin(address(pad)));
        admin.upgradeAndCall(ITransparentUpgradeableProxy(address(pad)), v4Impl, "");
        ChimiPadV4 v4 = ChimiPadV4(payable(address(pad)));
        vm.startPrank(creator);
        address oldBoth = v4.launch{value: 0.5 ether}("Old", "OLD", true, true);
        address oldPlain = v4.createTokenWithEth("Plain", "PLN", false);
        vm.stopPrank();
        uint256 coins = v4.allTokensLength();
        (address backing, uint16 backingBps,, uint16 stakerBps, uint16 creatorBps) = _legs(oldBoth);

        ChimiLaunchOptionsUpgrade.Addresses memory a =
            ChimiLaunchOptionsUpgrade.deploy(address(pad), b.burner, b.creatorLock, b.holderRewards);
        ChimiLaunchOptionsUpgrade.wire(a, address(pad));

        assertEq(address(pad.COIN_CODE()), a.coinCode);
        assertEq(address(pad.HOLDER_REWARDS()), b.holderRewards);
        assertEq(address(pad.BURNER()), b.burner);
        assertEq(address(pad.CREATOR_LOCK()), b.creatorLock);
        assertEq(pad.owner(), address(this));
        assertEq(pad.stakingPool(), b.burner);
        assertEq(pad.lpLocker(), s.locker);
        assertEq(pad.allTokensLength(), coins);
        assertEq(pad.getPool(oldPlain).creator, creator);
        (address backing2, uint16 backingBps2,, uint16 stakerBps2, uint16 creatorBps2) = _legs(oldBoth);
        assertEq(backing2, backing);
        assertEq(backingBps2, backingBps);
        assertEq(stakerBps2, stakerBps);
        assertEq(creatorBps2, creatorBps);

        // The old holder-rewards coin still shares, and has no fall.
        (, uint256 bought) = _buy(alice, oldBoth, 1 ether);
        _sell(alice, oldBoth, bought / 2);
        _sweep(oldBoth);
        (uint256 toHolders,) = CoinRewards(payable(hub.rewardsOf(oldBoth))).share();
        assertGt(toHolders, 0);
        assertGt(ChimiCoin(oldBoth).rewardsOf(creator), 0);

        // New launches take both options, and the old functions still launch.
        address fresh = _launch(true, 4_000, 120, 0.2 ether);
        (, backingBps,,, creatorBps) = _legs(fresh);
        assertEq(backingBps, 5_000);
        assertEq(creatorBps, 3_000);
        assertEq(ChimiCoinV2(fresh).antiSnipeBps(), 9_900);
        vm.prank(creator);
        address viaV4 = v4.launch("Via", "VIA", false, true);
        (, backingBps,,, creatorBps) = _legs(viaV4);
        assertEq(backingBps, 1_000);
        assertEq(creatorBps, 7_000);
    }

    function test_a_coins_address_can_still_be_predicted() public {
        // The plain coin's bytes come from the coin code now; they are the same bytes as before.
        bytes memory fromCode = ChimiCoinCode(b.coinCode).plainInitCode("Coin", "COIN", address(pad));
        assertEq(
            keccak256(fromCode),
            keccak256(abi.encodePacked(type(LaunchToken18).creationCode, abi.encode("Coin", "COIN", address(pad))))
        );
    }
}
