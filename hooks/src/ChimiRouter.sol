// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {IWETH} from "./interfaces/IWETH.sol";
import {IChimiLauncher} from "./interfaces/IChimi.sol";

/// @notice The swap path for coins launched by the ChimiLauncher: exact-in buys and sells in ETH.
/// Buys wrap the ETH and swap quote→token; sells swap token→quote and unwrap to the
/// recipient. Quoting uses the revert-and-catch pattern against the live pool. Integrators can also
/// route V4_SWAP through a Universal Router at the same pool; this router is what the site uses.
contract ChimiRouter is IUnlockCallback {
    using StateLibrary for IPoolManager;

    error Expired();
    error TooLittleOut();
    error OnlyPoolManager();
    error OnlyWETH();
    error NativeTransferFailed();
    error InputMismatch();
    /// @dev Carries a quote out of the PoolManager unlock by reverting with it.
    error QuoteOut(uint256 out);

    uint8 internal constant ACTION_SWAP = 0;
    uint8 internal constant ACTION_QUOTE = 1;

    IPoolManager public immutable poolManager;
    IWETH public immutable weth;
    IChimiLauncher public immutable launcher;

    struct SwapData {
        uint8 action;
        bool buy;
        address token;
        uint256 amountIn;
        uint256 minOut;
        address payer;
        address to;
    }

    /// @notice One trade through this router. `amountIn` and `amountOut` are what the trader paid and got (ETH on one
    /// side, the coin on the other), every fee included. `sqrtPriceX96` is the pool's price right after it, so the
    /// site can draw a coin's chart and list its trades from this one event, for every coin at once.
    event ChimiSwap(
        address indexed token,
        address indexed trader,
        bool buy,
        uint256 amountIn,
        uint256 amountOut,
        uint160 sqrtPriceX96
    );

    modifier checkDeadline(uint256 deadline) {
        if (block.timestamp > deadline) revert Expired();
        _;
    }

    constructor(IPoolManager poolManager_, IWETH weth_, IChimiLauncher launcher_) {
        poolManager = poolManager_;
        weth = weth_;
        launcher = launcher_;
    }

    /// @notice Buy `token` with exactly `msg.value` ETH.
    function buyExactIn(address token, uint256 minOut, address to, uint256 deadline)
        external
        payable
        checkDeadline(deadline)
        returns (uint256 out)
    {
        uint160 sqrtPriceX96;
        (out, sqrtPriceX96) = abi.decode(
            poolManager.unlock(abi.encode(SwapData(ACTION_SWAP, true, token, msg.value, minOut, msg.sender, to))),
            (uint256, uint160)
        );
        emit ChimiSwap(token, msg.sender, true, msg.value, out, sqrtPriceX96);
    }

    /// @notice Sell exactly `amountIn` of `token` for ETH. Requires token approval to this router.
    function sellExactIn(address token, uint256 amountIn, uint256 minOut, address to, uint256 deadline)
        external
        checkDeadline(deadline)
        returns (uint256 out)
    {
        uint160 sqrtPriceX96;
        (out, sqrtPriceX96) = abi.decode(
            poolManager.unlock(abi.encode(SwapData(ACTION_SWAP, false, token, amountIn, minOut, msg.sender, to))),
            (uint256, uint160)
        );
        emit ChimiSwap(token, msg.sender, false, amountIn, out, sqrtPriceX96);
    }

    /// @notice Quote a buy of `token` with `amountIn` ETH. Not view (runs the real swap and
    /// reverts internally); call via eth_call / simulate.
    function quoteBuyExactIn(address token, uint256 amountIn) external returns (uint256 out) {
        return _quote(token, amountIn, true);
    }

    /// @notice Quote a sell of `amountIn` tokens. Not view; call via eth_call / simulate.
    function quoteSellExactIn(address token, uint256 amountIn) external returns (uint256 out) {
        return _quote(token, amountIn, false);
    }

    function _quote(address token, uint256 amountIn, bool buy) private returns (uint256 out) {
        try poolManager.unlock(abi.encode(SwapData(ACTION_QUOTE, buy, token, amountIn, 0, msg.sender, msg.sender))) {
            revert InputMismatch(); // unreachable: the callback always reverts on quotes
        } catch (bytes memory reason) {
            if (reason.length != 36 || bytes4(reason) != QuoteOut.selector) {
                assembly ("memory-safe") {
                    revert(add(reason, 32), mload(reason))
                }
            }
            assembly ("memory-safe") {
                out := mload(add(reason, 36))
            }
        }
    }

    function unlockCallback(bytes calldata raw) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert OnlyPoolManager();
        SwapData memory d = abi.decode(raw, (SwapData));
        PoolKey memory key = launcher.poolKeyOf(d.token);
        bool quoteIs0 = Currency.unwrap(key.currency0) == address(weth);
        bool zeroForOne = d.buy ? quoteIs0 : !quoteIs0;

        BalanceDelta delta = poolManager.swap(
            key,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -int256(d.amountIn),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );

        (Currency inCurrency, Currency outCurrency) =
            zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        uint256 out = uint256(uint128(zeroForOne ? delta.amount1() : delta.amount0()));
        if (d.action == ACTION_QUOTE) revert QuoteOut(out);
        if (out < d.minOut) revert TooLittleOut();
        uint256 owed = uint256(uint128(-(zeroForOne ? delta.amount0() : delta.amount1())));
        if (owed != d.amountIn) revert InputMismatch();

        // pay the input side
        poolManager.sync(inCurrency);
        if (d.buy) {
            weth.deposit{value: owed}();
            weth.transfer(address(poolManager), owed);
        } else {
            // straight from the seller to the PoolManager: the router never holds tokens
            IERC20(d.token).transferFrom(d.payer, address(poolManager), owed);
        }
        poolManager.settle();

        // deliver the output side
        if (d.buy) {
            poolManager.take(outCurrency, d.to, out);
        } else {
            poolManager.take(outCurrency, address(this), out);
            weth.withdraw(out);
            (bool ok,) = d.to.call{value: out}("");
            if (!ok) revert NativeTransferFailed();
        }
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(key.toId());
        return abi.encode(out, sqrtPriceX96);
    }

    receive() external payable {
        if (msg.sender != address(weth)) revert OnlyWETH();
    }
}
