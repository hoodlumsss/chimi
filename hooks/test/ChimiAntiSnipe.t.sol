// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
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

/// @notice v4 launcher + hook: no first-buy cap, and the optional anti-snipe fall (buys start at a 99% hook-side fee
/// and fall in a straight line to the normal fee; the extra goes to holders once the fall is over).
contract ChimiAntiSnipeTest is Test {
    uint256 constant SUPPLY = 1_000_000_000e18;
    address constant DEAD = 0x000000000000000000000000000000000000dEaD;
    address constant HOOK_ADDR = address(uint160(0x1000000000000000000000000000000000002AcC));

    address OWNER = makeAddr("owner");
    address TREASURY = makeAddr("treasury");
    address FLYWHEEL = makeAddr("chimi burner");
    address CREATOR = makeAddr("creator");
    address ALICE = makeAddr("alice");
    address BOB = makeAddr("bob");
    address STRANGER = makeAddr("stranger");

    IPoolManager poolManager;
    WETH9 weth;
    ChimiLauncher launcher;
    ChimiHook hook;
    ChimiRouter router;
    Currency quote;

    function setUp() public {
        poolManager = IPoolManager(address(new PoolManager(OWNER)));
        weth = new WETH9("Wrapped Ether", "WETH");
        quote = Currency.wrap(address(weth));
        (launcher, hook, router) = _deploySet(HOOK_ADDR);
        for (uint256 i; i < 3; ++i) vm.deal([CREATOR, ALICE, BOB][i], 1_000 ether);
        vm.warp(1_000_000);
    }

    function _deploySet(address hookAddr) internal returns (ChimiLauncher l, ChimiHook h, ChimiRouter r) {
        l = new ChimiLauncher(poolManager, IWETH(address(weth)), OWNER);
        ChimiTokenFactory factory = new ChimiTokenFactory(address(l));
        deployCodeTo(
            "ChimiHook.sol:ChimiHook", abi.encode(poolManager, address(l), address(l.locker()), TREASURY, FLYWHEEL, OWNER), hookAddr
        );
        h = ChimiHook(payable(hookAddr));
        r = new ChimiRouter(poolManager, IWETH(address(weth)), IChimiLauncher(address(l)));
        vm.prank(OWNER);
        l.setModules(h, IChimiTokenFactory(address(factory)), IChimiRouter(address(r)));
    }

    function _params(uint32 antiSnipe, bool holderRewards)
        internal
        pure
        returns (ChimiLauncher.CreateParams memory)
    {
        return ChimiLauncher.CreateParams({
            name: "Coin",
            symbol: "COIN",
            metadataURI: "",
            startMcapWei: 45 ether,
            lockCliff: 0,
            lockVesting: 0,
            burnOwnCoin: true,
            holderRewardBps: holderRewards ? 1000 : 0,
            antiSnipeSeconds: antiSnipe
        });
    }

    function _launch(uint32 antiSnipe, uint256 firstBuy) internal returns (ChimiToken token, PoolKey memory key) {
        return _launchWith(launcher, _params(antiSnipe, true), firstBuy);
    }

    function _launchWith(ChimiLauncher l, ChimiLauncher.CreateParams memory p, uint256 firstBuy)
        internal
        returns (ChimiToken token, PoolKey memory key)
    {
        vm.prank(CREATOR);
        address t = l.create{value: firstBuy}(p);
        token = ChimiToken(payable(t));
        key = l.poolKeyOf(t);
    }

    function _buy(address who, ChimiToken token, uint256 amount) internal returns (uint256) {
        vm.prank(who);
        return router.buyExactIn{value: amount}(address(token), 0, who, block.timestamp);
    }

    /// @dev Everything the hook books (all buckets) must equal the claims it holds.
    function _assertBooksBalance(PoolKey memory key) internal view {
        PoolId id = key.toId();
        uint256 owed = hook.protocolFees() + hook.flywheelFees() + hook.creatorFees(id) + hook.burnFees(id)
            + hook.holderFees(id) + hook.snipeFees(id);
        assertEq(poolManager.balanceOf(address(hook), quote.toId()), owed, "hook claims != buckets");
    }

    // ---------------------------------------------------------------- first buy

    function test_firstBuyHasNoCap() public {
        // 60 ETH into a 45 ETH opening market cap buys well over half the supply
        (ChimiToken token,) = _launch(0, 60 ether);
        assertGt(token.balanceOf(CREATOR), SUPPLY / 2, "an unlocked first buy over 50% goes through");
    }

    function test_quoteLaunchMatchesAnUncappedFirstBuy() public {
        (address predicted,,, uint256 quoted) = launcher.quoteLaunch(_params(30, true), CREATOR, 20 ether);
        (ChimiToken token,) = _launchWith(launcher, _params(30, true), 20 ether);
        assertEq(address(token), predicted);
        assertApproxEqRel(token.balanceOf(CREATOR), quoted, 1e15, "first buy pays no anti-snipe fee");
    }

    // ---------------------------------------------------------------- the fall

    function test_offMeansNormalFee() public {
        (ChimiToken token, PoolKey memory key) = _launch(0, 0);
        assertEq(hook.snipeFeeBps(key), 0);
        (uint40 start, uint32 duration) = hook.antiSnipe(key.toId());
        assertEq(start, 0);
        assertEq(duration, 0);
        _buy(ALICE, token, 0.1 ether);
        assertEq(hook.snipeFees(key.toId()), 0);
        assertEq(hook.creatorFees(key.toId()), (0.001 ether * 6000) / 10_000, "1% hook fee, 60% to the creator");
    }

    function test_startsAt99AndFallsInAStraightLine() public {
        (, PoolKey memory key) = _launch(60, 0);
        (uint40 start, uint32 duration) = hook.antiSnipe(key.toId());
        assertEq(start, block.timestamp, "starts in the launch transaction");
        assertEq(duration, 60);
        assertEq(hook.snipeFeeBps(key), 9800, "99% hook side = 1% hook fee + 98% extra");
        uint256 t0 = start;
        vm.warp(t0 + 15);
        assertEq(hook.snipeFeeBps(key), 7350);
        vm.warp(t0 + 30);
        assertEq(hook.snipeFeeBps(key), 4900, "half way");
        vm.warp(t0 + 59);
        assertEq(hook.snipeFeeBps(key), 163);
        vm.warp(t0 + 60);
        assertEq(hook.snipeFeeBps(key), 0, "over at the end");
        assertTrue(hook.snipeOver(key));
    }

    function test_buyAtLaunchPays99Percent() public {
        (ChimiToken token, PoolKey memory key) = _launch(60, 0);
        PoolId id = key.toId();
        uint256 got = _buy(ALICE, token, 0.1 ether);
        assertEq(hook.snipeFees(id), 0.098 ether, "98% extra held for holders");
        assertEq(hook.creatorFees(id), (0.001 ether * 6000) / 10_000, "the normal 1% hook fee splits as usual");
        assertGt(got, 0);
        _assertBooksBalance(key);

        // the same buy once the fall is over gets ~100x the tokens
        (ChimiToken token2,) = _launch(60, 0);
        vm.warp(1_000_000 + 60);
        uint256 later = _buy(BOB, token2, 0.1 ether);
        assertApproxEqRel(later, got * 98, 0.05e18, "1% in vs 98% in");
    }

    function test_creatorFirstBuyPaysNoAntiSnipe() public {
        (ChimiToken token, PoolKey memory key) = _launch(300, 1 ether);
        assertEq(hook.snipeFees(key.toId()), 0, "first buy is made before the fall starts");
        assertEq(hook.creatorFees(key.toId()), (0.01 ether * 6000) / 10_000);
        assertGt(token.balanceOf(CREATOR), 0);
    }

    function test_sellsNeverPay() public {
        (ChimiToken token, PoolKey memory key) = _launch(300, 1 ether);
        uint256 bal = token.balanceOf(CREATOR);
        vm.startPrank(CREATOR);
        IERC20(address(token)).approve(address(router), bal / 2);
        router.sellExactIn(address(token), bal / 2, 0, CREATOR, block.timestamp);
        vm.stopPrank();
        assertEq(hook.snipeFees(key.toId()), 0, "a sell during the fall pays only the normal fee");
        _assertBooksBalance(key);
    }

    function test_exactOutBuyPaysTheSameShare() public {
        (ChimiToken token, PoolKey memory key) = _launch(60, 0);
        PoolSwapTest swapper = new PoolSwapTest(poolManager);
        vm.startPrank(ALICE);
        weth.deposit{value: 10 ether}();
        weth.approve(address(swapper), type(uint256).max);
        bool zeroForOne = Currency.unwrap(key.currency0) == address(weth); // quote in
        uint256 before = weth.balanceOf(ALICE);
        swapper.swap(
            key,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: int256(1_000e18), // exact out: 1,000 tokens
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}),
            ""
        );
        vm.stopPrank();
        uint256 paid = before - weth.balanceOf(ALICE);
        assertEq(token.balanceOf(ALICE), 1_000e18);
        uint256 hookSide = hook.snipeFees(key.toId()) + (hook.creatorFees(key.toId()) * 10_000) / 6000;
        assertApproxEqRel(hookSide, (paid * 9900) / 10_000, 1e15, "99% of what the buyer paid, like an exact-in buy");
        _assertBooksBalance(key);
    }

    // ---------------------------------------------------------------- where the extra goes

    function test_extraIsHeldUntilTheFallEndsThenGoesToHolders() public {
        (ChimiToken token, PoolKey memory key) = _launch(60, 1 ether); // the creator holds the first buy
        PoolId id = key.toId();
        _buy(ALICE, token, 0.1 ether);
        uint256 snipe = hook.snipeFees(id);
        uint256 holderShare = hook.holderFees(id);
        assertGt(snipe, 0);

        // during the fall only the normal holders' share goes out
        hook.distributeHolderRewards(key);
        assertEq(hook.snipeFees(id), snipe, "held until the fall ends");
        assertEq(hook.holderRewardsSent(id), holderShare);

        vm.warp(1_000_000 + 60);
        hook.distributeHolderRewards(key);
        assertEq(hook.snipeFees(id), 0);
        assertEq(hook.holderRewardsSent(id), holderShare + snipe);

        // the creator held ~all the earning supply: they get ~all of it; Alice gets her small share
        uint256 c = token.claimRewards(CREATOR);
        uint256 a = token.claimRewards(ALICE);
        assertApproxEqAbs(c + a, holderShare + snipe, 10, "everything shared out is claimable");
        assertGt(c, a * 50);
        _assertBooksBalance(key);
    }

    function test_extraGoesToHoldersEvenWithRewardsOff() public {
        (ChimiToken token, PoolKey memory key) = _launchWith(launcher, _params(60, false), 1 ether);
        PoolId id = key.toId();
        _buy(ALICE, token, 0.1 ether);
        assertEq(hook.holderFees(id), 0, "no holders' share of the normal fee");
        uint256 snipe = hook.snipeFees(id);
        assertGt(snipe, 0);
        vm.warp(1_000_000 + 60);
        assertEq(hook.distributeHolderRewards(key), snipe);
        assertGt(token.claimRewards(CREATOR), 0);
    }

    // ---------------------------------------------------------------- rules

    function test_tooLongIsRefused() public {
        vm.prank(CREATOR);
        vm.expectRevert(ChimiHook.BadConfig.selector);
        launcher.create(_params(30 minutes + 1, true));
        _launch(30 minutes, 0); // the longest is fine
    }

    function test_onlyTheLauncherStartsIt() public {
        (, PoolKey memory key) = _launch(60, 0);
        vm.prank(STRANGER);
        vm.expectRevert(ChimiHook.OnlyLauncher.selector);
        hook.startAntiSnipe(key);
        vm.prank(address(launcher));
        vm.expectRevert(ChimiHook.AntiSnipeAlreadyStarted.selector);
        hook.startAntiSnipe(key);
    }

    function testFuzz_booksBalanceThroughTheFall(uint32 duration, uint16 step, uint64 amount) public {
        duration = uint32(bound(duration, 1, 30 minutes));
        uint256 buy = bound(amount, 1e12, 0.3 ether);
        vm.prank(OWNER);
        launcher.setWindow(0, 1000); // no first-minute wallet cap here: this is about the fee books
        (ChimiToken token, PoolKey memory key) = _launch(duration, 2 ether);
        uint256 t = 1_000_000;
        for (uint256 i; i < 4; ++i) {
            t += bound(step, 0, duration);
            vm.warp(t);
            _buy(i % 2 == 0 ? ALICE : BOB, token, buy);
            _assertBooksBalance(key);
        }
        vm.warp(t + duration);
        hook.distributeHolderRewards(key);
        assertEq(hook.snipeFees(key.toId()), 0);
        _assertBooksBalance(key);
    }
}
