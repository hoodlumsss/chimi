// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {ChimiLauncher} from "../src/ChimiLauncher.sol";
import {ChimiHook} from "../src/ChimiHook.sol";
import {ChimiLocker} from "../src/ChimiLocker.sol";
import {ChimiRouter} from "../src/ChimiRouter.sol";
import {ChimiLiquidity} from "../src/ChimiLiquidity.sol";
import {ChimiTokenFactory} from "../src/ChimiTokenFactory.sol";
import {WETH9} from "./WETH9.sol";
import {IWETH} from "../src/interfaces/IWETH.sol";
import {IChimiLauncher, IChimiRouter, IChimiTokenFactory} from "../src/interfaces/IChimi.sol";

/// @dev Calls back into the liquidity contract when it is paid ETH.
contract Reenterer {
    ChimiLiquidity immutable liq;
    address token;
    int24 lower;
    int24 upper;

    constructor(ChimiLiquidity liq_) {
        liq = liq_;
    }

    function add(address token_, int24 lower_, int24 upper_, uint256 tokens) external payable {
        (token, lower, upper) = (token_, lower_, upper_);
        IERC20(token_).approve(address(liq), tokens);
        liq.add{value: msg.value}(token_, lower_, upper_, msg.value, tokens, 0, 0, block.timestamp);
    }

    receive() external payable {
        liq.collect(token, lower, upper, true);
    }
}

/// @notice Liquidity of your own on a launched coin's pool, through ChimiLiquidity, on a local v4 core.
contract ChimiLiquidityTest is Test {
    int24 constant SPACING = 200;
    address constant HOOK_ADDR = address(uint160(0x10000000000000000000000000000000000022Cc));

    address OWNER = makeAddr("owner");
    address TREASURY = makeAddr("treasury");
    address FLYWHEEL = makeAddr("chimi burner");
    address CREATOR = makeAddr("creator");
    address ALICE = makeAddr("alice");
    address BOB = makeAddr("bob");
    address TRADER = makeAddr("trader");

    IPoolManager poolManager;
    WETH9 weth;
    ChimiLauncher launcher;
    ChimiLocker locker;
    ChimiRouter router;
    ChimiLiquidity liq;

    address token;
    PoolKey key;
    int24 lower;
    int24 upper;

    function setUp() public {
        poolManager = IPoolManager(address(new PoolManager(OWNER)));
        weth = new WETH9("Wrapped Ether", "WETH");
        launcher = new ChimiLauncher(poolManager, IWETH(address(weth)), OWNER);
        locker = launcher.locker();
        ChimiTokenFactory factory = new ChimiTokenFactory(address(launcher));
        deployCodeTo(
            "ChimiHook.sol:ChimiHook",
            abi.encode(poolManager, address(launcher), address(locker), TREASURY, FLYWHEEL, OWNER),
            HOOK_ADDR
        );
        router = new ChimiRouter(poolManager, IWETH(address(weth)), IChimiLauncher(address(launcher)));
        vm.prank(OWNER);
        launcher.setModules(
            ChimiHook(payable(HOOK_ADDR)), IChimiTokenFactory(address(factory)), IChimiRouter(address(router))
        );
        liq = new ChimiLiquidity(poolManager, IWETH(address(weth)), IChimiLauncher(address(launcher)));

        vm.deal(CREATOR, 100 ether);
        vm.deal(TRADER, 100 ether);
        vm.prank(CREATOR);
        token = launcher.create(
            ChimiLauncher.CreateParams({
                name: "Chimi Test",
                symbol: "CHT",
                metadataURI: "",
                startMcapWei: 30 ether,
                lockCliff: 0,
                lockVesting: 0,
                burnOwnCoin: true,
                holderRewardBps: 0,
                antiSnipeSeconds: 0
            })
        );
        key = launcher.poolKeyOf(token);
        // past the coin's first minute, when a wallet may hold only 1%
        vm.warp(block.timestamp + 61);

        _fund(ALICE);
        _fund(BOB);
        (lower, upper) = _around(2000);
    }

    /// @dev 100 ETH, and coins bought with 10 of it, approved to the liquidity contract.
    function _fund(address who) internal {
        vm.deal(who, 100 ether);
        vm.startPrank(who);
        router.buyExactIn{value: 10 ether}(token, 0, who, block.timestamp);
        IERC20(token).approve(address(liq), type(uint256).max);
        vm.stopPrank();
    }

    /// @dev A band `width` ticks either side of the nearest tick the pool allows at or below the price.
    function _around(int24 width) internal view returns (int24, int24) {
        int24 floor = _floor();
        return (floor - width, floor + width);
    }

    function _floor() internal view returns (int24 floor) {
        (, int24 tick) = launcher.slot0Of(token);
        floor = (tick / SPACING) * SPACING;
        if (tick < 0 && tick % SPACING != 0) floor -= SPACING;
    }

    function _add(address who, uint256 eth, uint256 tokens)
        internal
        returns (uint128 liquidity, uint256 ethIn, uint256 tokensIn)
    {
        vm.prank(who);
        return liq.add{value: eth}(token, lower, upper, eth, tokens, 0, 0, block.timestamp);
    }

    /// @dev A buy and a sale, so the pool earns its fee on both sides.
    function _trade() internal {
        vm.startPrank(TRADER);
        uint256 bought = router.buyExactIn{value: 2 ether}(token, 0, TRADER, block.timestamp);
        IERC20(token).approve(address(router), bought);
        router.sellExactIn(token, bought, 0, TRADER, block.timestamp);
        vm.stopPrank();
    }

    function _holdsNothing() internal view {
        assertEq(address(liq).balance, 0, "no ETH left in the contract");
        assertEq(weth.balanceOf(address(liq)), 0, "no wrapped ETH left in the contract");
        assertEq(IERC20(token).balanceOf(address(liq)), 0, "no coins left in the contract");
    }

    function test_addWithEthTakesWhatFitsAndReturnsTheRest() public {
        uint256 locked = launcher.liquidityOf(token);
        uint256 ethBefore = ALICE.balance;
        uint256 coinsBefore = IERC20(token).balanceOf(ALICE);

        (uint128 liquidity, uint256 ethIn, uint256 tokensIn) = _add(ALICE, 5 ether, coinsBefore);

        assertGt(liquidity, 0, "liquidity");
        assertGt(ethIn, 0, "ETH side");
        assertGt(tokensIn, 0, "coin side");
        assertLe(ethIn, 5 ether, "never more ETH than offered");
        assertLe(tokensIn, coinsBefore, "never more coins than offered");
        assertTrue(
            ethIn == 5 ether || tokensIn == coinsBefore || ethIn > 5 ether - 1e9 || tokensIn > coinsBefore - 1e9,
            "one side all used"
        );
        assertEq(ethBefore - ALICE.balance, ethIn, "the ETH not used came back");
        assertEq(coinsBefore - IERC20(token).balanceOf(ALICE), tokensIn, "only the coins used left her wallet");
        assertEq(StateLibrary.getLiquidity(poolManager, key.toId()), locked + liquidity, "in the pool, in range");
        assertEq(launcher.liquidityOf(token), locked, "the locked position is untouched");

        ChimiLiquidity.Position[] memory hers = liq.positionsOf(ALICE);
        assertEq(hers.length, 1, "one position");
        assertEq(hers[0].token, token);
        assertEq(hers[0].tickLower, lower);
        assertEq(hers[0].tickUpper, upper);
        assertEq(hers[0].liquidity, liquidity);
        // what it holds is what went in, less the rounding the pool keeps
        assertApproxEqAbs(hers[0].eth, ethIn, 2, "holds the ETH");
        assertApproxEqAbs(hers[0].tokens, tokensIn, 2, "holds the coins");
        assertEq(hers[0].ethFees, 0);
        assertEq(hers[0].tokenFees, 0);
        assertEq(liq.positionCount(token), 1);
        _holdsNothing();
    }

    function test_feesShowAndCollectAsEth() public {
        (uint128 liquidity,,) = _add(ALICE, 5 ether, IERC20(token).balanceOf(ALICE));
        _trade();

        ChimiLiquidity.Position memory p = liq.positionOf(ALICE, token, lower, upper);
        assertGt(p.ethFees, 0, "fee from the buy");
        assertGt(p.tokenFees, 0, "fee from the sale");

        uint256 ethBefore = ALICE.balance;
        uint256 coinsBefore = IERC20(token).balanceOf(ALICE);
        vm.prank(ALICE);
        (uint256 ethFees, uint256 tokenFees) = liq.collect(token, lower, upper, true);
        assertEq(ethFees, p.ethFees, "paid what was shown");
        assertEq(tokenFees, p.tokenFees, "paid what was shown");
        assertEq(ALICE.balance - ethBefore, ethFees, "as ETH");
        assertEq(IERC20(token).balanceOf(ALICE) - coinsBefore, tokenFees, "and coins");

        p = liq.positionOf(ALICE, token, lower, upper);
        assertEq(p.liquidity, liquidity, "the position is as it was");
        assertEq(p.ethFees, 0, "nothing left to collect");
        assertEq(p.tokenFees, 0, "nothing left to collect");

        // the launch's own position earned its part of the same fee
        (uint256 quoteToHook, uint256 tokensBurned) = locker.collectFees(key);
        assertGt(quoteToHook, 0, "the locked position's ETH fee");
        assertGt(tokensBurned, 0, "the locked position's coin fee");
        _holdsNothing();
    }

    function test_removeAllPaysEverythingAndClosesThePosition() public {
        uint256 locked = launcher.liquidityOf(token);
        (uint128 liquidity, uint256 ethIn, uint256 tokensIn) = _add(ALICE, 5 ether, IERC20(token).balanceOf(ALICE));
        _trade();
        ChimiLiquidity.Position memory p = liq.positionOf(ALICE, token, lower, upper);

        uint256 ethBefore = ALICE.balance;
        uint256 coinsBefore = IERC20(token).balanceOf(ALICE);
        vm.prank(ALICE);
        (uint256 ethOut, uint256 tokensOut) = liq.remove(token, lower, upper, liquidity, 0, 0, true, block.timestamp);

        assertEq(ALICE.balance - ethBefore, ethOut, "ETH paid");
        assertEq(IERC20(token).balanceOf(ALICE) - coinsBefore, tokensOut, "coins paid");
        assertEq(ethOut, p.eth + p.ethFees, "what it held and what it earned");
        assertEq(tokensOut, p.tokens + p.tokenFees, "what it held and what it earned");
        // the price ended near where it began, so she is about whole, and ahead by the fee
        assertApproxEqRel(ethOut, ethIn, 0.05e18, "about the ETH that went in");
        assertApproxEqRel(tokensOut, tokensIn, 0.05e18, "about the coins that went in");

        assertEq(liq.positionsOf(ALICE).length, 0, "no position left");
        assertEq(liq.positionCount(token), 0, "none on the coin");
        assertEq(StateLibrary.getLiquidity(poolManager, key.toId()), locked, "the launch liquidity is what is left");
        vm.prank(ALICE);
        vm.expectRevert(ChimiLiquidity.NoPosition.selector);
        liq.collect(token, lower, upper, true);
        _holdsNothing();
    }

    function test_removePartThenAddMoreIsStillOnePosition() public {
        (uint128 first,,) = _add(ALICE, 2 ether, IERC20(token).balanceOf(ALICE));
        vm.prank(ALICE);
        liq.remove(token, lower, upper, first / 2, 0, 0, true, block.timestamp);
        assertEq(liq.positionOf(ALICE, token, lower, upper).liquidity, first - first / 2, "half left");

        _trade();
        uint256 owed = liq.positionOf(ALICE, token, lower, upper).ethFees;
        assertGt(owed, 0);
        uint256 ethBefore = ALICE.balance;
        (uint128 more, uint256 ethIn,) = _add(ALICE, 1 ether, IERC20(token).balanceOf(ALICE));
        // adding pays out what the position had earned: she is out the deposit, less the fee
        assertEq(ethBefore - ALICE.balance, ethIn - owed, "the fee came back with the deposit");

        assertEq(liq.positionsOf(ALICE).length, 1, "one position");
        assertEq(liq.positionCount(token), 1);
        assertEq(liq.positionOf(ALICE, token, lower, upper).liquidity, first - first / 2 + more);
        assertEq(liq.positionOf(ALICE, token, lower, upper).ethFees, 0);
        _holdsNothing();
    }

    function test_wrappedEthInAndOut() public {
        vm.startPrank(ALICE);
        weth.deposit{value: 5 ether}();
        IERC20(address(weth)).approve(address(liq), 5 ether);
        uint256 ethBefore = ALICE.balance;
        (uint128 liquidity, uint256 ethIn,) =
            liq.add(token, lower, upper, 5 ether, IERC20(token).balanceOf(ALICE), 0, 0, block.timestamp);
        assertEq(ALICE.balance, ethBefore, "no ETH moved");
        assertEq(weth.balanceOf(ALICE), 5 ether - ethIn, "wrapped ETH paid the ETH side");

        uint256 wrappedBefore = weth.balanceOf(ALICE);
        (uint256 ethOut,) = liq.remove(token, lower, upper, liquidity, 0, 0, false, block.timestamp);
        vm.stopPrank();
        assertEq(ALICE.balance, ethBefore, "no ETH moved");
        assertEq(weth.balanceOf(ALICE) - wrappedBefore, ethOut, "paid out as wrapped ETH");
        _holdsNothing();
    }

    function test_aBandAwayFromThePriceTakesOneSideOnly() public {
        bool coinIs0 = Currency.unwrap(key.currency0) == token;
        int24 floor = _floor();
        // Coins only: the band the price reaches when the coin gets dearer.
        (int24 lo, int24 hi) =
            coinIs0 ? (floor + 2 * SPACING, floor + 12 * SPACING) : (floor - 12 * SPACING, floor - 2 * SPACING);
        uint256 coins = IERC20(token).balanceOf(ALICE) / 2;
        uint256 ethBefore = ALICE.balance;
        vm.prank(ALICE);
        (, uint256 ethIn, uint256 tokensIn) = liq.add(token, lo, hi, 0, coins, 0, 0, block.timestamp);
        assertEq(ethIn, 0, "no ETH");
        assertApproxEqAbs(tokensIn, coins, 1e9, "all the coins offered");
        assertEq(ALICE.balance, ethBefore);

        // ETH only: the band on the other side.
        (lo, hi) = coinIs0 ? (floor - 12 * SPACING, floor - 2 * SPACING) : (floor + 2 * SPACING, floor + 12 * SPACING);
        vm.prank(ALICE);
        (, ethIn, tokensIn) = liq.add{value: 1 ether}(token, lo, hi, 1 ether, 0, 0, 0, block.timestamp);
        assertApproxEqAbs(ethIn, 1 ether, 1e9, "all the ETH offered");
        assertEq(tokensIn, 0, "no coins");
        assertEq(liq.positionsOf(ALICE).length, 2, "two positions");
        _holdsNothing();
    }

    function test_eachWalletsPositionIsItsOwn() public {
        (uint128 hers,,) = _add(ALICE, 3 ether, IERC20(token).balanceOf(ALICE));
        (uint128 his,,) = _add(BOB, 1 ether, IERC20(token).balanceOf(BOB));
        assertEq(liq.positionCount(token), 2);
        assertEq(liq.positionOf(ALICE, token, lower, upper).liquidity, hers);
        assertEq(liq.positionOf(BOB, token, lower, upper).liquidity, his);

        _trade();
        uint256 herFee = liq.positionOf(ALICE, token, lower, upper).ethFees;
        uint256 hisFee = liq.positionOf(BOB, token, lower, upper).ethFees;
        // the same band: fees in step with liquidity
        assertApproxEqRel(herFee * his, hisFee * hers, 0.001e18, "fees by share");

        // Bob can't take out more than his own, whatever sits in the same band.
        vm.prank(BOB);
        vm.expectRevert();
        liq.remove(token, lower, upper, his + 1, 0, 0, true, block.timestamp);

        // The first to arrive leaves: the other is still listed, on the wallet and on the coin.
        vm.prank(ALICE);
        liq.remove(token, lower, upper, hers, 0, 0, true, block.timestamp);
        assertEq(liq.positionsOf(ALICE).length, 0);
        assertEq(liq.positionCount(token), 1);
        ChimiLiquidity.Position[] memory left = liq.positionsOf(BOB);
        assertEq(left.length, 1);
        assertEq(left[0].liquidity, his);
        assertEq(left[0].ethFees, hisFee, "his fee is still his");

        (uint256 eth, uint256 tokens, uint256 count) = liq.addedTo(token, 0, 10);
        assertEq(count, 1);
        assertEq(eth, left[0].eth, "what was added to the pool is his position");
        assertEq(tokens, left[0].tokens);

        vm.prank(BOB);
        liq.remove(token, lower, upper, his, 0, 0, true, block.timestamp);
        assertEq(liq.positionCount(token), 0);
        (eth, tokens, count) = liq.addedTo(token, 0, 10);
        assertEq(eth + tokens + count, 0, "nothing added any more");
        _holdsNothing();
    }

    function test_addedToCountsInPages() public {
        _add(ALICE, 3 ether, IERC20(token).balanceOf(ALICE) / 2);
        _add(BOB, 1 ether, IERC20(token).balanceOf(BOB) / 2);
        (uint256 all, uint256 allTokens, uint256 count) = liq.addedTo(token, 0, 10);
        (uint256 a, uint256 aTokens,) = liq.addedTo(token, 0, 1);
        (uint256 b, uint256 bTokens,) = liq.addedTo(token, 1, 1);
        (uint256 none,,) = liq.addedTo(token, 2, 5);
        assertEq(count, 2);
        assertEq(a + b, all);
        assertEq(aTokens + bTokens, allTokens);
        assertEq(none, 0);
    }

    function test_refusals() public {
        uint256 coins = IERC20(token).balanceOf(ALICE);
        vm.startPrank(ALICE);
        vm.expectRevert(ChimiLiquidity.Expired.selector);
        liq.add{value: 1 ether}(token, lower, upper, 1 ether, coins, 0, 0, block.timestamp - 1);

        vm.expectRevert(ChimiLiquidity.BadValue.selector);
        liq.add{value: 1 ether}(token, lower, upper, 2 ether, coins, 0, 0, block.timestamp);

        vm.expectRevert(ChimiLiquidity.NothingToAdd.selector);
        liq.add(token, lower, upper, 0, 0, 0, 0, block.timestamp);

        // a minimum the price can't meet
        vm.expectRevert();
        liq.add{value: 1 ether}(token, lower, upper, 1 ether, coins, 1 ether + 1, 0, block.timestamp);

        vm.expectRevert(ChimiLiquidity.NoPosition.selector);
        liq.remove(token, lower, upper, 1, 0, 0, true, block.timestamp);

        // not a coin the launcher made
        vm.expectRevert(ChimiLauncher.UnknownToken.selector);
        liq.add{value: 1 ether}(address(weth), lower, upper, 1 ether, 0, 0, 0, block.timestamp);
        vm.stopPrank();

        vm.expectRevert(ChimiLiquidity.OnlyPoolManager.selector);
        liq.unlockCallback("");

        vm.deal(address(this), 1 ether);
        (bool ok,) = address(liq).call{value: 1 ether}("");
        assertFalse(ok, "takes ETH only from wrapped ETH");
    }

    function test_aWithdrawalBelowItsMinimumIsRefused() public {
        (uint128 liquidity, uint256 ethIn,) = _add(ALICE, 5 ether, IERC20(token).balanceOf(ALICE));
        vm.prank(ALICE);
        vm.expectRevert(ChimiLiquidity.PriceMoved.selector);
        liq.remove(token, lower, upper, liquidity, ethIn + 1 ether, 0, true, block.timestamp);
    }

    function test_theOneBeingPaidCannotCallBackIn() public {
        Reenterer r = new Reenterer(liq);
        uint256 coins = IERC20(token).balanceOf(ALICE) / 2;
        vm.prank(ALICE);
        IERC20(token).transfer(address(r), coins);
        // Far more ETH than the coins pair with: the rest is refunded, and the refund tries to call back in.
        vm.deal(address(this), 50 ether);
        vm.expectRevert(ChimiLiquidity.NativeTransferFailed.selector);
        r.add{value: 50 ether}(token, lower, upper, coins);
    }

    receive() external payable {}
}
