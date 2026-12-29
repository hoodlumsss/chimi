// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {ChimiLauncher} from "../src/ChimiLauncher.sol";
import {ChimiHook} from "../src/ChimiHook.sol";
import {ChimiLocker} from "../src/ChimiLocker.sol";
import {ChimiRouter} from "../src/ChimiRouter.sol";
import {ChimiToken} from "../src/ChimiToken.sol";
import {ChimiTokenFactory} from "../src/ChimiTokenFactory.sol";
import {WETH9} from "./WETH9.sol";
import {IWETH} from "../src/interfaces/IWETH.sol";
import {IChimiLauncher, IChimiRouter, IChimiTokenFactory} from "../src/interfaces/IChimi.sol";

/// @notice Rewards to holders: a share of every ETH fee, picked by the creator at launch, shared among a coin's
/// holders, in ETH, by balance. As the form starts: 60 creator / 10 holders / 10 burn / 15 platform / 5 flywheel. The
/// holders' share comes out of the creator's, up to all of it (70% with the burn on, 80% without).
contract ChimiHolderRewardsTest is Test {
    uint256 constant SUPPLY = 1_000_000_000e18;
    address constant DEAD = 0x000000000000000000000000000000000000dEaD;
    address constant HOOK_ADDR = address(uint160(0x10000000000000000000000000000000000022Cc));

    address OWNER = makeAddr("owner");
    address TREASURY = makeAddr("treasury");
    address FLYWHEEL = makeAddr("chimi burner");
    address CREATOR = makeAddr("creator");
    address ALICE = makeAddr("alice");
    address BOB = makeAddr("bob");
    address CAROL = makeAddr("carol");
    address STRANGER = makeAddr("stranger");

    IPoolManager poolManager;
    WETH9 weth;
    ChimiLauncher launcher;
    ChimiHook hook;
    ChimiLocker locker;
    ChimiRouter router;
    Currency quote;

    function setUp() public {
        poolManager = IPoolManager(address(new PoolManager(OWNER)));
        weth = new WETH9("Wrapped Ether", "WETH");
        quote = Currency.wrap(address(weth));
        launcher = new ChimiLauncher(poolManager, IWETH(address(weth)), OWNER);
        locker = launcher.locker();
        ChimiTokenFactory factory = new ChimiTokenFactory(address(launcher));
        deployCodeTo(
            "ChimiHook.sol:ChimiHook", abi.encode(poolManager, address(launcher), address(locker), TREASURY, FLYWHEEL, OWNER), HOOK_ADDR
        );
        hook = ChimiHook(payable(HOOK_ADDR));
        router = new ChimiRouter(poolManager, IWETH(address(weth)), IChimiLauncher(address(launcher)));
        vm.prank(OWNER);
        launcher.setModules(hook, IChimiTokenFactory(address(factory)), IChimiRouter(address(router)));
        for (uint256 i; i < 4; ++i) vm.deal([CREATOR, ALICE, BOB, CAROL][i], 1_000 ether);
        vm.warp(1_000_000);
    }

    /// @dev The two boxes as the form starts them: rewards on = the default 10%.
    function _launch(bool burnOwnCoin, bool holderRewards) internal returns (ChimiToken token, PoolKey memory key) {
        return _launchWith(burnOwnCoin, holderRewards ? launcher.HOLDER_REWARD_BPS() : 0);
    }

    function _params(bool burnOwnCoin, uint16 holderRewardBps)
        internal
        pure
        returns (ChimiLauncher.CreateParams memory)
    {
        return ChimiLauncher.CreateParams({
            name: "Coin",
            symbol: "COIN",
            metadataURI: "",
            startMcapWei: 30 ether,
            lockCliff: 0,
            lockVesting: 0,
            burnOwnCoin: burnOwnCoin,
            holderRewardBps: holderRewardBps,
            antiSnipeSeconds: 0
        });
    }

    function _launchWith(bool burnOwnCoin, uint16 holderRewardBps)
        internal
        returns (ChimiToken token, PoolKey memory key)
    {
        vm.prank(CREATOR);
        address t = launcher.create(_params(burnOwnCoin, holderRewardBps));
        token = ChimiToken(payable(t));
        key = launcher.poolKeyOf(t);
        vm.warp(block.timestamp + 120); // past the launch window
    }

    function _buy(address who, ChimiToken token, uint256 amount) internal returns (uint256) {
        vm.prank(who);
        return router.buyExactIn{value: amount}(address(token), 0, who, block.timestamp);
    }

    function _sell(address who, ChimiToken token, uint256 amount) internal returns (uint256 got) {
        vm.startPrank(who);
        IERC20(address(token)).approve(address(router), amount);
        got = router.sellExactIn(address(token), amount, 0, who, block.timestamp);
        vm.stopPrank();
    }

    function _shares(PoolKey memory key) internal view returns (uint16 creator, uint16 burn, uint16 holders) {
        (, creator,,, burn, holders) = hook.launchConfig(key.toId());
    }

    function _assertBooksBalance(PoolKey memory key) internal view {
        PoolId id = key.toId();
        uint256 owed = hook.protocolFees() + hook.flywheelFees() + hook.creatorFees(id) + hook.burnFees(id)
            + hook.holderFees(id);
        assertEq(poolManager.balanceOf(address(hook), quote.toId()), owed, "hook claims != buckets");
    }

    // ---------------------------------------------------------------- the split

    function test_bothTickedIsSixtyTenTenFifteenFive() public {
        (ChimiToken token, PoolKey memory key) = _launch(true, true);
        (uint16 c, uint16 b, uint16 h) = _shares(key);
        assertEq(c, 6000);
        assertEq(b, 1000);
        assertEq(h, 1000);

        _buy(ALICE, token, 10 ether); // 1% hook fee = 0.1 ether, split here at once
        PoolId id = key.toId();
        uint256 fee = 0.1 ether;
        assertEq(hook.creatorFees(id), (fee * 6000) / 10_000, "creator 60");
        assertEq(hook.holderFees(id), (fee * 1000) / 10_000, "holders 10");
        assertEq(hook.burnFees(id), (fee * 1000) / 10_000, "burn 10");
        assertEq(hook.flywheelFees(), (fee * 500) / 10_000, "flywheel 5");
        assertEq(hook.protocolFees(), (fee * 1500) / 10_000, "platform 15");
        _assertBooksBalance(key);
    }

    function test_untickedHoldersGoToTheCreator() public {
        (ChimiToken token, PoolKey memory key) = _launch(true, false);
        (uint16 c, uint16 b, uint16 h) = _shares(key);
        assertEq(c, 7000);
        assertEq(b, 1000);
        assertEq(h, 0);
        _buy(ALICE, token, 10 ether);
        assertEq(hook.holderFees(key.toId()), 0);
        assertEq(hook.creatorFees(key.toId()), 0.07 ether);
        assertEq(hook.protocolFees(), 0.015 ether, "platform still 15");
        _assertBooksBalance(key);
    }

    function test_noBurnWithHolders() public {
        (, PoolKey memory key) = _launch(false, true);
        (uint16 c, uint16 b, uint16 h) = _shares(key);
        assertEq(c, 7000);
        assertEq(b, 0);
        assertEq(h, 1000);
    }

    function test_bothUntickedIsEighty() public {
        (, PoolKey memory key) = _launch(false, false);
        (uint16 c, uint16 b, uint16 h) = _shares(key);
        assertEq(c, 8000);
        assertEq(b, 0);
        assertEq(h, 0);
    }

    function test_poolFeeSplitsTheSameWay() public {
        (ChimiToken token, PoolKey memory key) = _launch(true, true);
        _buy(ALICE, token, 10 ether);
        uint256 holdersBefore = hook.holderFees(key.toId());
        (uint256 quoteIn,) = locker.collectFees(key); // the 1% pool fee on the buy
        assertGt(quoteIn, 0);
        assertEq(hook.holderFees(key.toId()) - holdersBefore, (quoteIn * 1000) / 10_000);
        _assertBooksBalance(key);
    }

    // ---------------------------------------------------------------- a share the creator picks

    function test_creatorPicksTheHoldersShare() public {
        (ChimiToken token, PoolKey memory key) = _launchWith(true, 2500);
        (uint16 c, uint16 b, uint16 h) = _shares(key);
        assertEq(c, 4500, "the holders' share comes out of the creator's");
        assertEq(b, 1000);
        assertEq(h, 2500);

        _buy(ALICE, token, 10 ether);
        PoolId id = key.toId();
        uint256 fee = 0.1 ether;
        assertEq(hook.creatorFees(id), (fee * 4500) / 10_000, "creator 45");
        assertEq(hook.holderFees(id), (fee * 2500) / 10_000, "holders 25");
        assertEq(hook.burnFees(id), (fee * 1000) / 10_000, "burn 10");
        assertEq(hook.flywheelFees(), (fee * 500) / 10_000, "flywheel still 5");
        assertEq(hook.protocolFees(), (fee * 1500) / 10_000, "platform still 15");
        _assertBooksBalance(key);
    }

    function test_holdersCanTakeAllOfTheCreatorSide() public {
        assertEq(launcher.maxHolderRewardBps(true), 7000);
        (ChimiToken token, PoolKey memory key) = _launchWith(true, 7000);
        (uint16 c, uint16 b, uint16 h) = _shares(key);
        assertEq(c, 0, "the creator keeps nothing");
        assertEq(b, 1000);
        assertEq(h, 7000);
        assertEq(launcher.getLaunch(address(token)).creatorShareBps, 0);

        uint256 bought = _buy(ALICE, token, 10 ether);
        PoolId id = key.toId();
        assertEq(hook.creatorFees(id), 0);
        assertEq(hook.holderFees(id), 0.07 ether, "holders 70");
        assertEq(hook.protocolFees(), 0.015 ether, "platform still 15");
        assertEq(hook.flywheelFees(), 0.005 ether, "flywheel still 5");
        _assertBooksBalance(key);

        // and it reaches the holders: Alice is the only one who can earn
        assertEq(hook.distributeHolderRewards(key), 0.07 ether);
        assertEq(token.balanceOf(ALICE), bought);
        assertApproxEqAbs(token.rewardsOf(ALICE), 0.07 ether, 1);
        uint256 before = ALICE.balance;
        token.claimRewards(ALICE);
        assertApproxEqAbs(ALICE.balance - before, 0.07 ether, 1);
        _assertBooksBalance(key);

        // a claim sweeps the pool's own fee in (1% of the 9.9 that reached the pool) and still pays the creator nothing
        assertEq(hook.claimCreatorFees(key), 0, "nothing to claim, and no revert");
        assertApproxEqAbs(hook.holderFees(id), (0.099 ether * 7000) / 10_000, 2, "holders 70 of the pool fee too");
        _assertBooksBalance(key);
    }

    function test_withoutTheBurnHoldersCanTakeEighty() public {
        assertEq(launcher.maxHolderRewardBps(false), 8000);
        (ChimiToken token, PoolKey memory key) = _launchWith(false, 8000);
        (uint16 c, uint16 b, uint16 h) = _shares(key);
        assertEq(c, 0);
        assertEq(b, 0);
        assertEq(h, 8000);
        _buy(ALICE, token, 10 ether);
        assertEq(hook.holderFees(key.toId()), 0.08 ether);
        assertEq(hook.protocolFees(), 0.015 ether, "platform still 15");
        assertEq(hook.burnFees(key.toId()), 0);
        _assertBooksBalance(key);
    }

    function test_aShareAboveTheCreatorSideIsRefused() public {
        vm.startPrank(CREATOR);
        vm.expectRevert(ChimiLauncher.HolderShareTooHigh.selector);
        launcher.create(_params(true, 7001)); // the burn already takes 10 of the 80
        vm.expectRevert(ChimiLauncher.HolderShareTooHigh.selector);
        launcher.create(_params(false, 8001));
        vm.expectRevert(ChimiLauncher.HolderShareTooHigh.selector);
        launcher.create(_params(true, 8000)); // fine without the burn, too much with it
        vm.expectRevert(ChimiLauncher.HolderShareTooHigh.selector);
        launcher.create(_params(false, type(uint16).max));
        vm.stopPrank();
        assertEq(launcher.launchCount(), 0);
    }

    function test_hookCapsTheHoldersShare() public {
        PoolKey memory key = PoolKey(
            Currency.wrap(address(0x1111)), quote, 0x800000, 200, IHooks(address(hook))
        );
        vm.startPrank(address(launcher));
        vm.expectRevert(ChimiHook.BadConfig.selector);
        hook.registerLaunch(key, CREATOR, 0, 0, 8001, 0);
        vm.expectRevert(ChimiHook.BadConfig.selector);
        hook.registerLaunch(key, CREATOR, 1000, 1000, 8000, 0); // with the flywheel's 5, more than the whole fee
        hook.registerLaunch(key, CREATOR, 0, 0, 8000, 0); // the most a launch can give
        vm.stopPrank();
    }

    function test_fuzz_anyShareUpToTheCap(uint16 share, bool burnOwnCoin, uint96 buyIn) public {
        uint16 cap = launcher.maxHolderRewardBps(burnOwnCoin);
        share = uint16(bound(uint256(share), 0, cap));
        uint256 amount = bound(uint256(buyIn), 0.01 ether, 40 ether);
        (ChimiToken token, PoolKey memory key) = _launchWith(burnOwnCoin, share);
        (uint16 c, uint16 b, uint16 h) = _shares(key);
        assertEq(h, share);
        assertEq(uint256(c) + b + h, 8000, "creator + burn + holders is always the creator side");

        _buy(ALICE, token, amount);
        PoolId id = key.toId();
        uint256 fee = amount / 100;
        assertEq(hook.holderFees(id), (fee * share) / 10_000);
        assertEq(hook.creatorFees(id), (fee * c) / 10_000);
        // the platform takes what is left: never less than its 15%, and at most the other four cuts' rounding more
        assertGe(hook.protocolFees(), (fee * 1500) / 10_000);
        assertLe(hook.protocolFees(), (fee * 1500) / 10_000 + 4);
        _assertBooksBalance(key);
    }

    // ---------------------------------------------------------------- paying holders

    function test_holdersShareByBalanceAndClaimEth() public {
        (ChimiToken token, PoolKey memory key) = _launch(true, true);
        uint256 a = _buy(ALICE, token, 30 ether);
        uint256 b = _buy(BOB, token, 10 ether);
        _sell(ALICE, token, a / 10); // more fees
        a = token.balanceOf(ALICE);

        uint256 owed = hook.holderFees(key.toId());
        assertGt(owed, 0);
        uint256 sent = hook.distributeHolderRewards(key);
        assertEq(sent, owed);
        assertEq(hook.holderFees(key.toId()), 0);
        assertEq(hook.holderRewardsSent(key.toId()), owed);
        assertEq(address(token).balance, owed, "the coin holds the ETH");
        _assertBooksBalance(key);

        uint256 ra = token.rewardsOf(ALICE);
        uint256 rb = token.rewardsOf(BOB);
        // shares follow balances (the only earning holders here)
        assertApproxEqRel(ra * b, rb * a, 1e12);
        assertLe(ra + rb, owed);
        assertApproxEqAbs(ra + rb, owed, 2, "everything shared but rounding dust");

        // the pool, the burn address and the hook earn nothing
        assertEq(token.rewardsOf(address(poolManager)), 0);
        assertEq(token.rewardsOf(DEAD), 0);
        assertEq(token.rewardsOf(address(hook)), 0);

        uint256 before = ALICE.balance;
        vm.prank(STRANGER); // anyone may trigger a claim; it pays the holder
        assertEq(token.claimRewards(ALICE), ra);
        assertEq(ALICE.balance - before, ra, "paid in native ETH");
        assertEq(token.rewardsOf(ALICE), 0);
        assertEq(token.claimRewards(ALICE), 0, "nothing twice");
        token.claimRewards(BOB);
        assertLe(address(token).balance, 2);
    }

    function test_buyersAfterADepositDontEarnFromIt_sellersKeepWhatTheyEarned() public {
        (ChimiToken token, PoolKey memory key) = _launch(true, true);
        _buy(ALICE, token, 20 ether);
        hook.distributeHolderRewards(key);
        uint256 aliceEarned = token.rewardsOf(ALICE);
        assertGt(aliceEarned, 0);

        // Alice moves everything to Carol: Alice keeps what she earned, Carol starts at zero
        uint256 bal = token.balanceOf(ALICE);
        vm.prank(ALICE);
        token.transfer(CAROL, bal);
        assertEq(token.rewardsOf(ALICE), aliceEarned);
        assertEq(token.rewardsOf(CAROL), 0);

        // a late buyer earns nothing from fees already shared
        _buy(BOB, token, 5 ether);
        assertEq(token.rewardsOf(BOB), 0);

        // the next deposit is shared by who holds now: Carol and Bob, not Alice
        hook.distributeHolderRewards(key);
        assertEq(token.rewardsOf(ALICE), aliceEarned);
        assertGt(token.rewardsOf(CAROL), 0);
        assertGt(token.rewardsOf(BOB), 0);
    }

    function test_rewardsWaitUntilEnoughTokensCanEarn() public {
        (ChimiToken token,) = _launch(true, true);
        assertEq(token.earningSupply(), 0, "all in the pool");
        vm.deal(STRANGER, 1 ether);
        vm.prank(STRANGER);
        token.depositRewards{value: 1 ether}();
        assertEq(token.pendingRewards(), 1 ether);
        assertEq(token.rewardPerTokenMagnified(), 0);

        _buy(ALICE, token, 5 ether); // now well over 1,000,000 tokens earn
        assertGe(token.earningSupply(), token.MIN_EARNING_SUPPLY());
        assertEq(token.rewardsOf(ALICE), 0, "bought after the deposit");
        token.depositRewards(); // anyone may push what waits
        assertEq(token.pendingRewards(), 0);
        assertApproxEqAbs(token.rewardsOf(ALICE), 1 ether, 2);
    }

    function test_excludedSupplyTracksThePool() public {
        (ChimiToken token,) = _launch(true, true);
        assertEq(token.excludedSupply(), SUPPLY, "everything starts in system addresses");
        uint256 got = _buy(ALICE, token, 10 ether);
        assertEq(token.earningSupply(), got);
        assertEq(token.excludedSupply(), SUPPLY - got);
        _sell(ALICE, token, got / 2);
        assertEq(token.earningSupply(), token.balanceOf(ALICE));
    }

    function test_distributeIsANoOpWhenEmpty_andOpenToAnyone() public {
        (ChimiToken token, PoolKey memory key) = _launch(true, true);
        vm.prank(STRANGER);
        assertEq(hook.distributeHolderRewards(key), 0);
        _buy(ALICE, token, 10 ether);
        vm.prank(STRANGER);
        assertGt(hook.distributeHolderRewards(key), 0);
    }

    function test_untickedCoinNeverDistributes() public {
        (ChimiToken token, PoolKey memory key) = _launch(true, false);
        _buy(ALICE, token, 10 ether);
        locker.collectFees(key);
        assertEq(hook.distributeHolderRewards(key), 0);
        assertEq(address(token).balance, 0);
    }

    function test_claimCannotReenter() public {
        (ChimiToken token, PoolKey memory key) = _launch(true, true);
        Reenterer r = new Reenterer(token);
        vm.deal(address(r), 10 ether);
        r.buy(router, 5 ether);
        hook.distributeHolderRewards(key);
        assertGt(token.rewardsOf(address(r)), 0);
        vm.expectRevert(ChimiToken.RewardTransferFailed.selector); // the nested claim reverts, so the payment fails
        token.claimRewards(address(r));
    }

    function test_fuzz_sharesFollowBalances(uint96 aIn, uint96 bIn) public {
        uint256 a = bound(uint256(aIn), 0.5 ether, 40 ether);
        uint256 b = bound(uint256(bIn), 0.5 ether, 40 ether);
        (ChimiToken token, PoolKey memory key) = _launch(true, true);
        uint256 ta = _buy(ALICE, token, a);
        uint256 tb = _buy(BOB, token, b);
        uint256 owed = hook.holderFees(key.toId());
        hook.distributeHolderRewards(key);
        uint256 ra = token.rewardsOf(ALICE);
        uint256 rb = token.rewardsOf(BOB);
        assertApproxEqAbs(ra + rb, owed, 2);
        assertApproxEqRel(ra * tb, rb * ta, 1e12);
    }
}

/// @dev Holds the coin and tries to claim again from inside its own payment.
contract Reenterer {
    ChimiToken token;

    constructor(ChimiToken t) {
        token = t;
    }

    function buy(ChimiRouter router, uint256 amount) external {
        router.buyExactIn{value: amount}(address(token), 0, address(this), block.timestamp);
    }

    receive() external payable {
        token.claimRewards(address(this));
    }
}
