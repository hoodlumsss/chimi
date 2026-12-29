// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Permanent owner of every launch position, directly on the PoolManager.
/// @dev Liquidity only ever goes IN: `lockLaunchLiquidity` (launcher-only) adds the launch position, and there is
/// no decrease, burn, or transfer. `collectFees` (anyone) pokes the position with a ZERO liquidity delta, which
/// moves no liquidity and only realizes the pool fee it has earned: the quote (ETH) side is minted to the hook as
/// claims and booked into the hook's split; the coin side is burned to 0x…dEaD. The hook's `beforeRemoveLiquidity`
/// also reverts for this sender on any non-zero delta, so even a locker bug could not pull liquidity. Launch
/// positions deliberately do NOT live in PositionManager: PositionManager is the PoolManager `sender` for every NFT
/// position, so a hook could not tell the launch position from any other LP's.
contract ChimiLocker is IUnlockCallback {
    error OnlyLauncher();
    error OnlyPoolManager();
    error UnknownPosition();

    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint8 internal constant ACTION_LOCK = 0;
    uint8 internal constant ACTION_COLLECT = 1;

    IPoolManager public immutable poolManager;
    address public immutable launcher;

    struct Position {
        int24 tickLower;
        int24 tickUpper;
        bool exists;
    }

    /// @notice The launch position of each pool.
    mapping(PoolId => Position) public positions;

    event FeesCollected(PoolId indexed poolId, address indexed by, uint256 quoteToHook, uint256 tokensBurned);

    constructor(IPoolManager poolManager_) {
        poolManager = poolManager_;
        launcher = msg.sender;
    }

    /// @notice Add the launch position. The token amount owed must already sit in this contract;
    /// sub-wei rounding dust stays here forever (effectively burned).
    function lockLaunchLiquidity(PoolKey calldata key, int24 tickLower, int24 tickUpper, uint128 liquidity) external {
        if (msg.sender != launcher) revert OnlyLauncher();
        positions[key.toId()] = Position(tickLower, tickUpper, true);
        poolManager.unlock(abi.encode(ACTION_LOCK, abi.encode(key, tickLower, tickUpper, liquidity)));
    }

    /// @notice Realize a launch position's pool fee: ETH side to the hook's split, coin side burned. Anyone.
    function collectFees(PoolKey calldata key) external returns (uint256 quoteToHook, uint256 tokensBurned) {
        if (!positions[key.toId()].exists) revert UnknownPosition();
        bytes memory out = poolManager.unlock(abi.encode(ACTION_COLLECT, abi.encode(key)));
        (quoteToHook, tokensBurned) = abi.decode(out, (uint256, uint256));
        emit FeesCollected(key.toId(), msg.sender, quoteToHook, tokensBurned);
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert OnlyPoolManager();
        (uint8 action, bytes memory inner) = abi.decode(data, (uint8, bytes));
        if (action == ACTION_LOCK) {
            (PoolKey memory key, int24 tickLower, int24 tickUpper, uint128 liquidity) =
                abi.decode(inner, (PoolKey, int24, int24, uint128));
            (BalanceDelta delta,) = poolManager.modifyLiquidity(
                key,
                ModifyLiquidityParams({
                    tickLower: tickLower,
                    tickUpper: tickUpper,
                    liquidityDelta: int256(uint256(liquidity)),
                    salt: bytes32(0)
                }),
                ""
            );
            if (delta.amount0() < 0) _pay(key.currency0, uint256(uint128(-delta.amount0())));
            if (delta.amount1() < 0) _pay(key.currency1, uint256(uint128(-delta.amount1())));
            return "";
        }
        return _collect(abi.decode(inner, (PoolKey)));
    }

    function _collect(PoolKey memory key) private returns (bytes memory) {
        Position memory p = positions[key.toId()];
        (BalanceDelta delta,) = poolManager.modifyLiquidity(
            key,
            ModifyLiquidityParams({tickLower: p.tickLower, tickUpper: p.tickUpper, liquidityDelta: 0, salt: bytes32(0)}),
            ""
        );
        bool quoteIs0 = Currency.unwrap(key.currency0) == IChimiLauncherWeth(launcher).weth();
        uint256 quoteAmt = uint256(uint128(quoteIs0 ? delta.amount0() : delta.amount1()));
        uint256 tokenAmt = uint256(uint128(quoteIs0 ? delta.amount1() : delta.amount0()));
        Currency quote = quoteIs0 ? key.currency0 : key.currency1;
        Currency token = quoteIs0 ? key.currency1 : key.currency0;
        if (quoteAmt > 0) {
            // the fee becomes the hook's claims, then the hook books the split
            poolManager.mint(address(key.hooks), quote.toId(), quoteAmt);
            IChimiHookFees(address(key.hooks)).accrueLpFee(key, quoteAmt);
        }
        if (tokenAmt > 0) poolManager.take(token, DEAD, tokenAmt);
        return abi.encode(quoteAmt, tokenAmt);
    }

    function _pay(Currency currency, uint256 amount) private {
        poolManager.sync(currency);
        IERC20(Currency.unwrap(currency)).transfer(address(poolManager), amount);
        poolManager.settle();
    }
}

interface IChimiLauncherWeth {
    function weth() external view returns (address);
}

interface IChimiHookFees {
    function accrueLpFee(PoolKey calldata key, uint256 quoteAmount) external;
}
