// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @notice Pricing and liquidity math for a single-sided fair launch.
/// @dev Ported from Flux's v3 LaunchMath: handles both currency sort orders. The quote asset is a
/// wrapped ETH, so the launched token may be currency0 or currency1.
library LaunchMath {
    error PriceOutOfRange();
    error TickOutOfRange();

    /// @notice Start price and tick for a launch at a target fully-diluted market cap.
    /// @dev Snapping only ever lowers the token's start price, by under one tick spacing.
    /// @param mcapWei target FDV in quote wei for the whole supply
    /// @param supply  total token supply (wei, 18 decimals)
    /// @param tokenIs0 true when the launched token sorts before the quote asset
    function startState(uint256 mcapWei, uint256 supply, bool tokenIs0, int24 tickSpacing)
        internal
        pure
        returns (uint160 sqrtPriceX96, int24 tick)
    {
        // pool price is currency1/currency0: quote-per-token when the token is currency0,
        // token-per-quote when the token is currency1.
        uint256 ratioX192 = tokenIs0
            ? FullMath.mulDiv(mcapWei, 1 << 192, supply)
            : FullMath.mulDiv(supply, 1 << 192, mcapWei);
        uint256 sqrtRaw = Math.sqrt(ratioX192);
        if (sqrtRaw <= TickMath.MIN_SQRT_PRICE || sqrtRaw >= TickMath.MAX_SQRT_PRICE) revert PriceOutOfRange();

        int24 rawTick = TickMath.getTickAtSqrtPrice(uint160(sqrtRaw));
        if (tokenIs0) {
            // lower pool price = lower token price: floor to spacing
            tick = floorToSpacing(rawTick, tickSpacing);
        } else {
            // higher pool price = lower token price: ceil to spacing, and bump one spacing when the
            // snapped price would still sit below the exact ratio (rawTick already on a multiple)
            tick = ceilToSpacing(rawTick, tickSpacing);
            if (TickMath.getSqrtPriceAtTick(tick) < uint160(sqrtRaw)) tick += tickSpacing;
        }

        // the launch range must be non-empty on the token side
        if (tokenIs0) {
            if (tick >= maxUsableTick(tickSpacing)) revert TickOutOfRange();
        } else {
            if (tick <= minUsableTick(tickSpacing)) revert TickOutOfRange();
        }
        sqrtPriceX96 = TickMath.getSqrtPriceAtTick(tick);
    }

    /// @notice The single-sided launch position: the whole supply on the token side of the start price.
    /// @dev The current price sits exactly on the range edge, so the quote side of the mint is zero.
    /// Liquidity rounds down, so the amount settled never exceeds `supply` (dust stays in the locker).
    function launchPosition(uint160 sqrtStart, int24 startTick, bool tokenIs0, int24 tickSpacing, uint256 supply)
        internal
        pure
        returns (int24 tickLower, int24 tickUpper, uint128 liquidity)
    {
        if (tokenIs0) {
            tickLower = startTick;
            tickUpper = maxUsableTick(tickSpacing);
            liquidity =
                LiquidityAmounts.getLiquidityForAmount0(sqrtStart, TickMath.getSqrtPriceAtTick(tickUpper), supply);
        } else {
            tickLower = minUsableTick(tickSpacing);
            tickUpper = startTick;
            liquidity =
                LiquidityAmounts.getLiquidityForAmount1(TickMath.getSqrtPriceAtTick(tickLower), sqrtStart, supply);
        }
    }

    /// @notice Preview of a quote-in swap against the launch position, ignoring range exits.
    /// @dev Only valid while the swap stays inside the launch range; fine for first-buy previews
    /// (capped at 10% of supply). `quoteIn` must already have hook fees subtracted.
    function previewBuy(uint160 sqrtP, uint128 liquidity, uint256 quoteIn, bool tokenIs0)
        internal
        pure
        returns (uint256 tokensOut, uint160 sqrtPAfter)
    {
        if (tokenIs0) {
            // quote is currency1: buys push the price up
            sqrtPAfter = SqrtPriceMath.getNextSqrtPriceFromInput(sqrtP, liquidity, quoteIn, false);
            tokensOut = SqrtPriceMath.getAmount0Delta(sqrtP, sqrtPAfter, liquidity, false);
        } else {
            // quote is currency0: buys push the price down
            sqrtPAfter = SqrtPriceMath.getNextSqrtPriceFromInput(sqrtP, liquidity, quoteIn, true);
            tokensOut = SqrtPriceMath.getAmount1Delta(sqrtPAfter, sqrtP, liquidity, false);
        }
    }

    function floorToSpacing(int24 tick, int24 spacing) internal pure returns (int24) {
        int24 q = tick / spacing;
        if (tick % spacing != 0 && tick < 0) q--;
        return q * spacing;
    }

    function ceilToSpacing(int24 tick, int24 spacing) internal pure returns (int24) {
        int24 q = tick / spacing;
        if (tick % spacing != 0 && tick > 0) q++;
        return q * spacing;
    }

    function maxUsableTick(int24 spacing) internal pure returns (int24) {
        return (TickMath.MAX_TICK / spacing) * spacing;
    }

    function minUsableTick(int24 spacing) internal pure returns (int24) {
        return (TickMath.MIN_TICK / spacing) * spacing;
    }
}
