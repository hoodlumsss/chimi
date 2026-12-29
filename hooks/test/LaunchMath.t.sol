// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {LaunchMath} from "../src/libraries/LaunchMath.sol";

/// Pure math tests: both currency sort orders, snapping direction, and that the single-sided
/// position never needs more than the supply (and no quote at all).
contract LaunchMathTest is Test {
    uint256 constant SUPPLY = 1_000_000_000e18;
    int24 constant SPACING = 200;

    function test_startState_tokenIs0_lowersPriceWithinOneSpacing() public pure {
        (uint160 sqrtPrice, int24 tick) = LaunchMath.startState(30 ether, SUPPLY, true, SPACING);
        assertEq(tick % SPACING, 0, "tick not snapped");
        assertEq(sqrtPrice, TickMath.getSqrtPriceAtTick(tick), "price not at tick");

        // implied mcap = price * supply; price = (sqrtPrice/2^96)^2 (quote per token when token is c0)
        uint256 impliedMcap = FullMath.mulDiv(FullMath.mulDiv(sqrtPrice, sqrtPrice, 1 << 96), SUPPLY, 1 << 96);
        assertLe(impliedMcap, 30 ether, "snapping raised the price");
        // one spacing of 200 ticks is ~2%: snapped price must be within that
        assertGe(impliedMcap, (30 ether * 97) / 100, "snapped more than one spacing");
    }

    function test_startState_tokenIs1_lowersPriceWithinOneSpacing() public pure {
        (uint160 sqrtPrice, int24 tick) = LaunchMath.startState(30 ether, SUPPLY, false, SPACING);
        assertEq(tick % SPACING, 0);
        assertEq(sqrtPrice, TickMath.getSqrtPriceAtTick(tick));

        // pool price is token-per-quote; implied mcap = supply^2... invert instead:
        // mcap = supply / price = supply * 2^192 / sqrtPrice^2
        uint256 priceX96 = FullMath.mulDiv(sqrtPrice, sqrtPrice, 1 << 96);
        uint256 impliedMcap = FullMath.mulDiv(SUPPLY, 1 << 96, priceX96);
        assertLe(impliedMcap, 30 ether, "snapping raised the price");
        assertGe(impliedMcap, (30 ether * 97) / 100, "snapped more than one spacing");
    }

    function testFuzz_startState_bothOrders(uint256 mcap, bool tokenIs0) public pure {
        mcap = bound(mcap, 1 ether, 100_000 ether);
        (uint160 sqrtPrice, int24 tick) = LaunchMath.startState(mcap, SUPPLY, tokenIs0, SPACING);
        assertEq(tick % SPACING, 0);
        assertEq(sqrtPrice, TickMath.getSqrtPriceAtTick(tick));

        uint256 impliedMcap;
        if (tokenIs0) {
            impliedMcap = FullMath.mulDiv(FullMath.mulDiv(sqrtPrice, sqrtPrice, 1 << 96), SUPPLY, 1 << 96);
        } else {
            impliedMcap = FullMath.mulDiv(SUPPLY, 1 << 96, FullMath.mulDiv(sqrtPrice, sqrtPrice, 1 << 96));
        }
        assertLe(impliedMcap, mcap);
        assertGe(impliedMcap, (mcap * 97) / 100);
    }

    function testFuzz_launchPosition_supplySufficesAndNoQuote(uint256 mcap, bool tokenIs0) public pure {
        mcap = bound(mcap, 1 ether, 100_000 ether);
        (uint160 sqrtStart, int24 startTick) = LaunchMath.startState(mcap, SUPPLY, tokenIs0, SPACING);
        (int24 tickLower, int24 tickUpper, uint128 liquidity) =
            LaunchMath.launchPosition(sqrtStart, startTick, tokenIs0, SPACING, SUPPLY);

        assertGt(liquidity, 0, "no liquidity");
        assertLt(tickLower, tickUpper, "empty range");

        if (tokenIs0) {
            assertEq(tickLower, startTick, "range must start at the current price");
            // token owed (rounded up, as the PoolManager does) never exceeds supply
            uint256 owed = SqrtPriceMath.getAmount0Delta(
                sqrtStart, TickMath.getSqrtPriceAtTick(tickUpper), liquidity, true
            );
            assertLe(owed, SUPPLY, "needs more than supply");
            assertGe(owed, (SUPPLY * 999) / 1000, "locks under 99.9% of supply");
            // quote side is empty: current price sits exactly on the lower edge
        } else {
            assertEq(tickUpper, startTick, "range must end at the current price");
            uint256 owed = SqrtPriceMath.getAmount1Delta(
                TickMath.getSqrtPriceAtTick(tickLower), sqrtStart, liquidity, true
            );
            assertLe(owed, SUPPLY, "needs more than supply");
            assertGe(owed, (SUPPLY * 999) / 1000, "locks under 99.9% of supply");
        }
    }

    function test_previewBuy_movesPriceTheRightWay() public pure {
        (uint160 sqrtStart, int24 startTick) = LaunchMath.startState(30 ether, SUPPLY, true, SPACING);
        (,, uint128 liquidity) = LaunchMath.launchPosition(sqrtStart, startTick, true, SPACING, SUPPLY);
        (uint256 outSmall, uint160 after1) = LaunchMath.previewBuy(sqrtStart, liquidity, 0.1 ether, true);
        (uint256 outBig, uint160 after2) = LaunchMath.previewBuy(sqrtStart, liquidity, 1 ether, true);
        assertGt(outSmall, 0);
        assertGt(outBig, outSmall, "not monotonic");
        assertGt(after1, sqrtStart, "buy must raise a token0 pool price");
        assertGt(after2, after1);

        (sqrtStart, startTick) = LaunchMath.startState(30 ether, SUPPLY, false, SPACING);
        (,, liquidity) = LaunchMath.launchPosition(sqrtStart, startTick, false, SPACING, SUPPLY);
        (uint256 out1, uint160 down) = LaunchMath.previewBuy(sqrtStart, liquidity, 1 ether, false);
        assertGt(out1, 0);
        assertLt(down, sqrtStart, "buy must lower a token1 pool price");
    }

    function test_snapHelpers() public pure {
        assertEq(LaunchMath.floorToSpacing(399, 200), 200);
        assertEq(LaunchMath.floorToSpacing(-1, 200), -200);
        assertEq(LaunchMath.floorToSpacing(-200, 200), -200);
        assertEq(LaunchMath.floorToSpacing(400, 200), 400);
        assertEq(LaunchMath.ceilToSpacing(1, 200), 200);
        assertEq(LaunchMath.ceilToSpacing(-399, 200), -200);
        assertEq(LaunchMath.ceilToSpacing(-400, 200), -400);
        assertEq(LaunchMath.ceilToSpacing(200, 200), 200);
    }
}
