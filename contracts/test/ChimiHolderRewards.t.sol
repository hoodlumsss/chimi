// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ProxyAdmin} from "@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol";
import {ITransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import {ChimiMainnet} from "../script/ChimiMainnet.sol";
import {ChimiFeeChoice} from "../script/ChimiFeeChoice.sol";
import {ChimiHolderRewardsUpgrade} from "../script/ChimiHolderRewardsUpgrade.sol";
import {WETH9} from "../script/testnet/WETH9.sol";
import {ChimiBurner} from "../src/ChimiBurner.sol";
import {ChimiCoin} from "../src/ChimiCoin.sol";
import {ChimiCreatorLock} from "../src/ChimiCreatorLock.sol";
import {ChimiHolderRewards, CoinRewards} from "../src/ChimiHolderRewards.sol";
import {ChimiPadV3} from "../src/ChimiPadV3.sol";
import {ChimiPadV4} from "../src/ChimiPadV4.sol";
import {InstantErc20QuoteFactoryProxyInit} from "../src/InstantErc20QuoteFactoryProxyInit.sol";
import {MonLock} from "../src/MonLock.sol";
import {EthPaid} from "./EthPaid.sol";

interface IRouterHR {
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

/// @notice "Rewards to holders": ChimiPadV4.launch / launchLocked, ChimiCoin's rewards and ChimiHolderRewards'
///         CoinRewards, on a stack built the mainnet way (script/ChimiMainnet.sol), plus the upgrade the live GIWA
///         Sepolia pad gets from V3 (script/ChimiHolderRewardsUpgrade.sol).
contract ChimiHolderRewardsTest is Test, EthPaid {
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint24 internal constant FEE = 20_000;
    uint256 internal constant SUPPLY = 1_000_000_000e18;

    address internal platform = makeAddr("platform");
    address internal keeper = makeAddr("keeper");
    address internal creator = makeAddr("creator");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal stranger = makeAddr("stranger");

    ChimiMainnet.Stack internal s;
    ChimiMainnet.Burns internal b;
    ChimiPadV4 internal pad;
    ChimiHolderRewards internal hub;
    ChimiBurner internal burner;
    MonLock internal locker;

    function setUp() public {
        vm.etch(WETH, address(new WETH9()).code);
        vm.deal(creator, 1_000 ether);
        vm.deal(alice, 1_000 ether);
        vm.deal(bob, 1_000 ether);
        vm.deal(stranger, 1_000 ether);
        s = ChimiMainnet.deployStack(_params());
        address chimi = ChimiMainnet.launchChimi(s, "Chimi", "CHIMI", 0);
        b = ChimiMainnet.deployBurns(s, WETH, chimi, s.swapRouter02, FEE, keeper, address(this));
        ChimiMainnet.wireBurns(s, b, platform);
        pad = ChimiPadV4(payable(s.pad));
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

    function _launch(bool burnOwn, bool holders, uint256 firstBuy) internal returns (address token) {
        vm.prank(creator);
        token = pad.launch{value: firstBuy}("Coin", "COIN", burnOwn, holders);
    }

    function _buy(address who, address token, uint256 ethIn) internal returns (uint256 out) {
        vm.prank(who);
        out = IRouterHR(s.swapRouter02).exactInputSingle{value: ethIn}(
            IRouterHR.ExactInputSingleParams(WETH, token, FEE, who, ethIn, 0, 0)
        );
    }

    function _sell(address who, address token, uint256 amount) internal returns (uint256 out) {
        vm.startPrank(who);
        IERC20(token).approve(s.swapRouter02, amount);
        out = IRouterHR(s.swapRouter02).exactInputSingle(IRouterHR.ExactInputSingleParams(token, WETH, FEE, who, amount, 0, 0));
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

    // ─── the split ────────────────────────────────────────────────────────────────────────────────────────────

    function test_both_choices_split_60_creator_10_holders_10_burn_5_chimi_15_platform() public {
        address token = _launch(true, true, 0);
        address rewards = hub.rewardsOf(token);
        address coinBurner = burner.burnerOf(token);
        assertTrue(rewards != address(0) && coinBurner != address(0));
        (address backing, uint16 backingBps, address staker, uint16 stakerBps, uint16 creatorBps) = _legs(token);
        assertEq(backing, rewards, "the leg goes to the coin's rewards");
        assertEq(backingBps, 2_000, "holders and burn together");
        assertEq(staker, address(burner));
        assertEq(stakerBps, 500, "CHIMI burn");
        assertEq(creatorBps, 6_000, "creator");
        (address c, address br, uint16 burnBps) = CoinRewards(payable(rewards)).config();
        assertEq(c, token);
        assertEq(br, coinBurner);
        assertEq(burnBps, 5_000, "half the leg is the burn's");

        // Real fees: a 1 ETH buy, sold back, swept, shared.
        uint256 bought = _buy(alice, token, 1 ether);
        _sell(alice, token, bought / 2);
        uint256 wethFee = _sweep(token);
        IERC20 weth = IERC20(WETH);
        uint256 leg = (wethFee * 2_000) / 10_000;
        assertEq(weth.balanceOf(rewards), leg, "20% waits in the coin's rewards");
        assertEq(_ethPaid(creator), (wethFee * 6_000) / 10_000, "creator 60%, as ETH");
        assertEq(address(burner).balance, (wethFee * 500) / 10_000, "CHIMI burn 5%");
        assertApproxEqAbs(_ethPaid(platform), (wethFee * 1_500) / 10_000, 3, "platform 15%, as ETH");
        assertEq(weth.balanceOf(creator) + weth.balanceOf(platform), 0, "none of it is left wrapped");

        vm.prank(stranger);
        (uint256 toHolders, uint256 toBurner) = CoinRewards(payable(rewards)).share();
        assertEq(toBurner, leg / 2, "10% to the coin's burner");
        assertEq(toHolders, leg - leg / 2, "10% to the holders");
        assertEq(weth.balanceOf(coinBurner), toBurner, "as WETH, where the keeper's burn spends it");
        assertEq(ChimiCoin(token).totalRewardsDistributed(), toHolders, "as ETH in the coin");
        assertEq(token.balance, toHolders);
        assertEq(CoinRewards(payable(rewards)).pending(), 0);

        // The keeper's burn works as for any burning coin.
        uint256 deadBefore = IERC20(token).balanceOf(DEAD);
        uint256 earningBefore = ChimiCoin(token).earningSupply();
        vm.prank(keeper);
        (uint256 spent, uint256 out) = burner.burnCoin(token, type(uint256).max, 0);
        assertEq(spent, toBurner);
        assertGt(out, 0);
        assertEq(IERC20(token).balanceOf(DEAD) - deadBefore, out, "all of it burned");
        assertEq(ChimiCoin(token).earningSupply(), earningBefore, "burned coins came from the pool: holders' shares unchanged");
    }

    function test_holders_alone_split_70_creator_10_holders_5_chimi_15_platform() public {
        address token = _launch(false, true, 0);
        address rewards = hub.rewardsOf(token);
        assertEq(burner.burnerOf(token), address(0), "no burn");
        (address backing, uint16 backingBps,, uint16 stakerBps, uint16 creatorBps) = _legs(token);
        assertEq(backing, rewards);
        assertEq(backingBps, 1_000);
        assertEq(stakerBps, 500);
        assertEq(creatorBps, 7_000);
        (, address br, uint16 burnBps) = CoinRewards(payable(rewards)).config();
        assertEq(br, address(0));
        assertEq(burnBps, 0);

        _buy(alice, token, 1 ether);
        uint256 wethFee = _sweep(token);
        (uint256 toHolders, uint256 toBurner) = CoinRewards(payable(rewards)).share();
        assertEq(toBurner, 0);
        assertEq(toHolders, (wethFee * 1_000) / 10_000, "all 10% to holders");
        assertEq(_ethPaid(creator), (wethFee * 7_000) / 10_000);
        assertEq(IERC20(WETH).balanceOf(creator), 0);
    }

    function test_burn_alone_is_v3s_70_10_5_15_with_a_plain_coin() public {
        address token = _launch(true, false, 0);
        assertEq(hub.rewardsOf(token), address(0));
        (address backing, uint16 backingBps,, uint16 stakerBps, uint16 creatorBps) = _legs(token);
        assertEq(backing, burner.burnerOf(token));
        assertEq(backingBps, 1_000);
        assertEq(stakerBps, 500);
        assertEq(creatorBps, 7_000);
        _assertPlainCoin(token);
    }

    function test_neither_is_80_5_15_with_a_plain_coin() public {
        address token = _launch(false, false, 0);
        assertEq(hub.rewardsOf(token), address(0));
        assertEq(burner.burnerOf(token), address(0));
        uint256 positionId = pad.getPool(token).positionId;
        (, uint16 creatorBps) = locker.creatorSplits(positionId);
        (address staker, uint16 stakerBps) = locker.stakerSplits(positionId);
        assertEq(creatorBps, 8_000);
        assertEq(staker, address(burner));
        assertEq(stakerBps, 500);
        _assertPlainCoin(token);
    }

    function test_v3s_launch_functions_still_work_without_holder_rewards() public {
        vm.startPrank(creator);
        address a = pad.createTokenWithEth{value: 0.1 ether}("Old", "OLD", true);
        (address c, uint256 id) = pad.createTokenWithEthLocked{value: 0.1 ether}("Old", "OLD", false, 30 days, 0);
        vm.stopPrank();
        assertTrue(burner.burnerOf(a) != address(0));
        assertEq(hub.rewardsOf(a), address(0));
        assertEq(hub.rewardsOf(c), address(0));
        assertGt(ChimiCreatorLock(b.creatorLock).getLock(id).amount, 0);
        _assertPlainCoin(a);
        _assertPlainCoin(c);
    }

    function test_the_choices_dont_carry_over_to_the_next_launch() public {
        address first = _launch(true, true, 0);
        vm.prank(creator);
        address second = pad.createTokenWithEth("Next", "NXT", false);
        assertTrue(hub.rewardsOf(first) != address(0));
        assertEq(hub.rewardsOf(second), address(0));
        assertEq(burner.burnerOf(second), address(0));
        _assertPlainCoin(second);
    }

    function test_the_launch_events_say_which() public {
        vm.expectEmit(false, false, false, false, address(pad));
        emit ChimiPadV4.HolderRewardsChoice(address(0), address(0), 1_000, 1_000);
        address token = _launch(true, true, 0);
        assertEq(hub.rewardCoinsLength(), 1);
        assertEq(hub.rewardCoins(0), token);
    }

    function _assertPlainCoin(address token) internal view {
        (bool ok,) = token.staticcall(abi.encodeWithSignature("launchFinished()"));
        assertFalse(ok, "a plain LaunchToken18, not a ChimiCoin");
        assertEq(IERC20(token).totalSupply(), SUPPLY);
    }

    // ─── who earns ────────────────────────────────────────────────────────────────────────────────────────────

    function test_system_addresses_never_earn() public {
        address token = _launch(true, true, 1 ether);
        ChimiCoin coin = ChimiCoin(token);
        address pool = pad.getPool(token).uniPool;
        assertTrue(coin.launchFinished());
        assertEq(coin.PAD(), address(pad));
        assertTrue(coin.excluded(address(pad)), "pad");
        assertTrue(coin.excluded(pool), "pool");
        assertTrue(coin.excluded(DEAD), "burn address");
        assertTrue(coin.excluded(address(locker)), "locker");
        assertTrue(coin.excluded(b.creatorLock), "creator lock");
        assertFalse(coin.excluded(creator));
        // Only the creator's first buy earns, and the launch's rounding dust, which the pad sends its treasury.
        uint256 dust = coin.balanceOf(platform);
        assertLt(dust, 1e9, "a few wei");
        assertEq(coin.earningSupply(), coin.balanceOf(creator) + dust);
        assertGt(coin.balanceOf(creator), coin.MIN_EARNING_SUPPLY());
        assertEq(coin.excludedSupply(), SUPPLY - coin.balanceOf(creator) - dust);
    }

    function test_rewards_follow_holdings_and_claims_pay_eth() public {
        address token = _launch(true, true, 1 ether);
        ChimiCoin coin = ChimiCoin(token);
        _buy(alice, token, 2 ether);
        _buy(bob, token, 1 ether);
        _sweep(token);
        CoinRewards(payable(hub.rewardsOf(token))).share();
        uint256 shared = coin.totalRewardsDistributed();
        assertGt(shared, 0);

        uint256 earning = coin.earningSupply();
        address[3] memory holders = [creator, alice, bob];
        uint256 sum;
        for (uint256 i; i < 3; i++) {
            uint256 r = coin.rewardsOf(holders[i]);
            assertApproxEqAbs(r, (shared * coin.balanceOf(holders[i])) / earning, 2, "by balance");
            sum += r;
        }
        assertApproxEqAbs(sum, shared, 3, "all of it is someone's");
        assertLe(sum, shared, "never more than was shared");

        uint256 before = alice.balance;
        uint256 owed = coin.rewardsOf(alice);
        vm.prank(stranger);
        assertEq(coin.claimRewards(alice), owed, "anyone may claim for a holder");
        assertEq(alice.balance - before, owed, "paid to the holder, in ETH");
        assertEq(coin.rewardsOf(alice), 0);
        assertEq(coin.rewardsClaimed(alice), owed);
        assertEq(coin.claimRewards(alice), 0, "nothing twice");
        // The pool, the burn address and the rest earn nothing.
        assertEq(coin.rewardsOf(pad.getPool(token).uniPool), 0);
        assertEq(coin.rewardsOf(DEAD), 0);
    }

    function test_a_buyer_after_a_share_earns_nothing_from_it_and_a_seller_keeps_what_was_earned() public {
        address token = _launch(false, true, 1 ether);
        ChimiCoin coin = ChimiCoin(token);
        uint256 aliceBought = _buy(alice, token, 1 ether);
        vm.deal(address(this), 1 ether);
        coin.depositRewards{value: 1 ether}();
        uint256 aliceEarned = coin.rewardsOf(alice);
        assertGt(aliceEarned, 0);

        // Bob buys after: nothing from that deposit.
        _buy(bob, token, 1 ether);
        assertEq(coin.rewardsOf(bob), 0);

        // Alice sells everything: she keeps what she had earned, and earns nothing from the next deposit.
        _sell(alice, token, aliceBought);
        assertEq(coin.balanceOf(alice), 0);
        assertEq(coin.rewardsOf(alice), aliceEarned);
        coin.depositRewards{value: 0}();
        vm.deal(address(this), 1 ether);
        coin.depositRewards{value: 1 ether}();
        assertEq(coin.rewardsOf(alice), aliceEarned);
        assertGt(coin.rewardsOf(bob), 0);

        // A transfer moves future rewards, not past ones.
        uint256 bobBefore = coin.rewardsOf(bob);
        uint256 bobBal = coin.balanceOf(bob);
        vm.prank(bob);
        coin.transfer(alice, bobBal);
        assertEq(coin.rewardsOf(bob), bobBefore);
        assertEq(coin.rewardsOf(alice), aliceEarned);
    }

    function test_too_few_earning_coins_wait_for_the_next_deposit() public {
        address token = _launch(false, true, 0);
        ChimiCoin coin = ChimiCoin(token);
        assertLt(coin.earningSupply(), 1e9, "nothing but the launch's rounding dust");
        vm.deal(address(this), 2 ether);
        coin.depositRewards{value: 1 ether}();
        assertEq(coin.pendingRewards(), 1 ether, "nobody to share with yet");
        assertEq(coin.totalRewardsDistributed(), 0);

        _buy(alice, token, 0.5 ether);
        assertGt(coin.earningSupply(), coin.MIN_EARNING_SUPPLY());
        coin.depositRewards{value: 1 ether}();
        assertEq(coin.pendingRewards(), 0);
        assertEq(coin.totalRewardsDistributed(), 2 ether, "the waiting deposit goes out with the next");
        assertApproxEqAbs(coin.rewardsOf(alice), 2 ether, 1, "the only holder gets it all");
    }

    function test_a_locked_first_buy_earns_nothing_until_it_is_claimed_out() public {
        vm.prank(creator);
        (address token, uint256 id) = pad.launchLocked{value: 1 ether}("Locked", "LCK", true, true, 30 days, 0);
        ChimiCoin coin = ChimiCoin(token);
        ChimiCreatorLock cl = ChimiCreatorLock(b.creatorLock);
        assertEq(coin.balanceOf(creator), 0);
        assertGt(coin.balanceOf(b.creatorLock), 0);
        assertEq(coin.earningSupply(), coin.balanceOf(platform), "the lock holds the first buy and doesn't earn");

        _buy(alice, token, 1 ether);
        vm.deal(address(this), 1 ether);
        coin.depositRewards{value: 1 ether}();
        assertApproxEqAbs(coin.rewardsOf(alice), 1 ether, 1, "alice is the only one earning");
        assertEq(coin.rewardsOf(b.creatorLock), 0);

        vm.warp(block.timestamp + 31 days);
        vm.prank(creator);
        cl.claim(id);
        assertGt(coin.balanceOf(creator), 0);
        assertEq(coin.rewardsOf(creator), 0, "nothing from before the claim");
        vm.deal(address(this), 1 ether);
        coin.depositRewards{value: 1 ether}();
        assertGt(coin.rewardsOf(creator), 0, "earns from then on");
    }

    // ─── CoinRewards ──────────────────────────────────────────────────────────────────────────────────────────

    function test_share_is_open_to_anyone_and_takes_eth_too() public {
        address token = _launch(true, true, 1 ether);
        CoinRewards r = CoinRewards(payable(hub.rewardsOf(token)));
        vm.prank(stranger);
        (bool ok,) = address(r).call{value: 1 ether}("");
        assertTrue(ok, "takes plain ETH");
        assertEq(r.pending(), 1 ether);
        vm.prank(stranger);
        (uint256 toHolders, uint256 toBurner) = r.share();
        assertEq(toBurner, 0.5 ether);
        assertEq(toHolders, 0.5 ether);
        assertEq(IERC20(WETH).balanceOf(burner.burnerOf(token)), 0.5 ether, "wrapped for the burner");
        assertEq(r.totalToHolders(), 0.5 ether);
        assertEq(r.totalToBurner(), 0.5 ether);
        (toHolders, toBurner) = r.share();
        assertEq(toHolders + toBurner, 0, "nothing waiting, nothing sent");
    }

    function test_only_the_pad_creates_rewards_and_finishes_a_launch() public {
        address token = _launch(false, true, 1 ether);
        vm.expectRevert(ChimiHolderRewards.NotPad.selector);
        hub.createCoinRewards(token, address(0), 0);
        vm.expectRevert(ChimiCoin.NotPad.selector);
        ChimiCoin(token).finishLaunch(alice);
        vm.prank(address(pad));
        vm.expectRevert(ChimiCoin.LaunchFinished.selector);
        ChimiCoin(token).finishLaunch(alice);
        // The pad asking twice gets the same rewards back.
        vm.prank(address(pad));
        assertEq(hub.createCoinRewards(token, address(0), 0), hub.rewardsOf(token));
        vm.prank(address(pad));
        vm.expectRevert(ChimiHolderRewards.BadBurn.selector);
        hub.createCoinRewards(alice, address(0), 5_000);
    }

    // ─── the upgrade from V3 (what GIWA Sepolia gets) ─────────────────────────────────────────────────────────

    function test_upgrade_from_v3_keeps_every_coin_and_setting() public {
        // A V3 pad like the live one: the stack, CHIMI, the burner and the creator lock, on ChimiPadV3.
        ChimiMainnet.Stack memory s3 = ChimiMainnet.deployStack(_params());
        address chimi = ChimiMainnet.launchChimi(s3, "Chimi", "CHIMI", 0);
        ChimiBurner burner3 = new ChimiBurner(WETH, chimi, s3.swapRouter02, FEE, s3.pad, keeper, address(this));
        ChimiCreatorLock lock3 = new ChimiCreatorLock(s3.pad);
        InstantErc20QuoteFactoryProxyInit(payable(s3.pad)).setStakingPool(address(burner3));
        ProxyAdmin(ChimiFeeChoice.proxyAdmin(s3.pad)).upgradeAndCall(
            ITransparentUpgradeableProxy(s3.pad), address(new ChimiPadV3(WETH, 18, WETH, address(burner3), address(lock3))), ""
        );
        vm.prank(creator);
        address old = ChimiPadV3(payable(s3.pad)).createTokenWithEth{value: 0.1 ether}("Before", "BFR", true);
        uint256 oldPosition = ChimiPadV3(payable(s3.pad)).getPool(old).positionId;
        uint256 coins = ChimiPadV3(payable(s3.pad)).allTokensLength();

        ChimiHolderRewardsUpgrade.Addresses memory a = ChimiHolderRewardsUpgrade.deploy(s3.pad, address(burner3), address(lock3));
        ChimiHolderRewardsUpgrade.wire(a, s3.pad);

        ChimiPadV4 v4 = ChimiPadV4(payable(s3.pad));
        assertEq(address(v4.HOLDER_REWARDS()), a.holderRewards);
        assertEq(address(v4.BURNER()), address(burner3));
        assertEq(address(v4.CREATOR_LOCK()), address(lock3));
        assertEq(v4.owner(), address(this));
        assertEq(v4.stakingPool(), address(burner3));
        assertEq(v4.allTokensLength(), coins);
        assertEq(v4.getPool(old).positionId, oldPosition, "the coin from before is where it was");
        (address wallet, uint16 bps) = MonLock(payable(s3.locker)).creatorSplits(oldPosition);
        assertEq(wallet, creator);
        assertEq(bps, 7_000, "and keeps its split");
        vm.expectRevert();
        v4.initialize(platform, platform, address(this), address(this), 1);

        vm.prank(creator);
        address token = v4.launch{value: 1 ether}("After", "AFT", true, true);
        assertTrue(ChimiHolderRewards(a.holderRewards).rewardsOf(token) != address(0));
        assertTrue(burner3.burnerOf(token) != address(0));
        assertTrue(ChimiCoin(token).launchFinished());
    }
}
