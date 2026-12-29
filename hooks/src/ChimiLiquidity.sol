// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPoint128} from "@uniswap/v4-core/src/libraries/FixedPoint128.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

import {IWETH} from "./interfaces/IWETH.sol";
import {IChimiLauncher} from "./interfaces/IChimi.sol";

/// @notice Liquidity of your own on a launched coin's pool: add it in ETH and the coin, collect the pool fee it
/// earns, take it out again. It sits beside the locked launch liquidity and has nothing to do with it.
///
/// A position is a wallet, a coin and a price band. In the PoolManager every one of them belongs to this contract,
/// told apart by a salt that is the wallet's address, so the pool keeps each wallet's liquidity and fees on its own
/// and only that wallet can reach them. This contract never holds a coin, and holds ETH only inside one call: the
/// ETH it wraps on the way in, the ETH it unwraps on the way out. Positions can't be moved to another wallet.
///
/// Nothing here has an owner or a switch. It only works on coins the launcher made.
contract ChimiLiquidity is IUnlockCallback, ReentrancyGuardTransient {
    using StateLibrary for IPoolManager;
    using SafeERC20 for IERC20;

    error Expired();
    error OnlyPoolManager();
    error OnlyWETH();
    error NativeTransferFailed();
    /// @dev msg.value is either nothing (the ETH side is paid in wrapped ETH) or exactly the ETH offered.
    error BadValue();
    error NothingToAdd();
    error NoPosition();
    /// @dev The price moved: the deposit would take less, or the withdrawal give less, than the minimums allow.
    error PriceMoved();

    IPoolManager public immutable poolManager;
    IWETH public immutable weth;
    IChimiLauncher public immutable launcher;

    /// @dev One position, as the lists keep it. `who` is the wallet in a coin's list and unused in a wallet's.
    struct Ref {
        address who;
        address token;
        int24 tickLower;
        int24 tickUpper;
    }

    /// @notice A position as it stands now. `eth` and `tokens` are what it holds at the pool's price; the fees are
    /// what it has earned and not collected.
    struct Position {
        address owner;
        address token;
        int24 tickLower;
        int24 tickUpper;
        uint128 liquidity;
        uint256 eth;
        uint256 tokens;
        uint256 ethFees;
        uint256 tokenFees;
    }

    struct Op {
        address owner;
        address token;
        int24 tickLower;
        int24 tickUpper;
        bool adding;
        uint128 liquidity; // removing: how much to take out (0 only collects)
        uint256 ethDesired; // adding
        uint256 tokensDesired; // adding
        uint256 ethMin;
        uint256 tokensMin;
        uint256 value; // ETH sent with the call
        bool asEth; // pay the ETH side out as ETH, not wrapped ETH
    }

    struct Done {
        uint128 liquidity; // added or removed
        uint256 eth; // the position's own ETH side, in or out, without fees
        uint256 tokens;
        uint256 ethFees;
        uint256 tokenFees;
        uint256 ethUsed; // of the ETH sent
        uint256 ethToUnwrap; // wrapped ETH this contract took, to hand on as ETH
    }

    mapping(address owner => Ref[]) private _ofOwner;
    mapping(address token => Ref[]) private _ofToken;
    /// @dev Where a position sits in each list, plus one. Zero: not listed.
    mapping(bytes32 id => uint256) private _ownerSlot;
    mapping(bytes32 id => uint256) private _tokenSlot;

    /// @notice A position changed. `liquidityDelta` is what went in (positive) or came out; `eth` and `tokens` are
    /// its own two sides of that, and the fees are what was paid out with it.
    event LiquidityChanged(
        address indexed token,
        address indexed owner,
        int24 tickLower,
        int24 tickUpper,
        int256 liquidityDelta,
        uint256 eth,
        uint256 tokens,
        uint256 ethFees,
        uint256 tokenFees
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

    // ---------------------------------------------------------------- add, remove, collect

    /// @notice Add liquidity to `token`'s pool between two ticks: a new position, or more of the one the caller
    /// already has there. Takes as much of `ethDesired` and `tokensDesired` as fit together at the pool's price and
    /// leaves the rest with the caller. Send the ETH with the call (what isn't used comes straight back), or send
    /// none and the ETH side is taken as wrapped ETH. The coin, and wrapped ETH when used, need an approval to this
    /// contract. Fees an existing position has earned are paid out with it.
    function add(
        address token,
        int24 tickLower,
        int24 tickUpper,
        uint256 ethDesired,
        uint256 tokensDesired,
        uint256 ethMin,
        uint256 tokensMin,
        uint256 deadline
    ) external payable nonReentrant checkDeadline(deadline) returns (uint128 liquidity, uint256 eth, uint256 tokens) {
        if (msg.value != 0 && msg.value != ethDesired) revert BadValue();
        Op memory op = Op({
            owner: msg.sender,
            token: token,
            tickLower: tickLower,
            tickUpper: tickUpper,
            adding: true,
            liquidity: 0,
            ethDesired: ethDesired,
            tokensDesired: tokensDesired,
            ethMin: ethMin,
            tokensMin: tokensMin,
            value: msg.value,
            asEth: msg.value != 0
        });
        Done memory done = _run(op);
        emit LiquidityChanged(
            token,
            msg.sender,
            tickLower,
            tickUpper,
            int256(uint256(done.liquidity)),
            done.eth,
            done.tokens,
            done.ethFees,
            done.tokenFees
        );
        return (done.liquidity, done.eth, done.tokens);
    }

    /// @notice Take `liquidity` out of the caller's position, with every fee it has earned. `asEth` pays the ETH
    /// side as ETH; otherwise as wrapped ETH.
    function remove(
        address token,
        int24 tickLower,
        int24 tickUpper,
        uint128 liquidity,
        uint256 ethMin,
        uint256 tokensMin,
        bool asEth,
        uint256 deadline
    ) external nonReentrant checkDeadline(deadline) returns (uint256 eth, uint256 tokens) {
        Done memory done = _change(token, tickLower, tickUpper, liquidity, ethMin, tokensMin, asEth);
        return (done.eth + done.ethFees, done.tokens + done.tokenFees);
    }

    /// @notice Pay the caller the fees their position has earned. The position itself stays as it is.
    function collect(address token, int24 tickLower, int24 tickUpper, bool asEth)
        external
        nonReentrant
        returns (uint256 ethFees, uint256 tokenFees)
    {
        Done memory done = _change(token, tickLower, tickUpper, 0, 0, 0, asEth);
        return (done.ethFees, done.tokenFees);
    }

    function _change(
        address token,
        int24 tickLower,
        int24 tickUpper,
        uint128 liquidity,
        uint256 ethMin,
        uint256 tokensMin,
        bool asEth
    ) private returns (Done memory done) {
        if (_ownerSlot[_id(msg.sender, token, tickLower, tickUpper)] == 0) revert NoPosition();
        Op memory op = Op({
            owner: msg.sender,
            token: token,
            tickLower: tickLower,
            tickUpper: tickUpper,
            adding: false,
            liquidity: liquidity,
            ethDesired: 0,
            tokensDesired: 0,
            ethMin: ethMin,
            tokensMin: tokensMin,
            value: 0,
            asEth: asEth
        });
        done = _run(op);
        emit LiquidityChanged(
            token,
            msg.sender,
            tickLower,
            tickUpper,
            -int256(uint256(done.liquidity)),
            done.eth,
            done.tokens,
            done.ethFees,
            done.tokenFees
        );
    }

    /// @dev One change inside the PoolManager, then the lists, then the ETH. ETH leaves last and only after the
    /// PoolManager is locked again, so whoever receives it finds nothing half done.
    function _run(Op memory op) private returns (Done memory done) {
        done = abi.decode(poolManager.unlock(abi.encode(op)), (Done));
        _list(op.owner, op.token, op.tickLower, op.tickUpper);
        if (done.ethToUnwrap > 0) weth.withdraw(done.ethToUnwrap);
        uint256 back = op.value - done.ethUsed + done.ethToUnwrap;
        if (back > 0) {
            (bool ok,) = op.owner.call{value: back}("");
            if (!ok) revert NativeTransferFailed();
        }
    }

    function unlockCallback(bytes calldata raw) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert OnlyPoolManager();
        Op memory op = abi.decode(raw, (Op));
        PoolKey memory key = launcher.poolKeyOf(op.token);
        bool ethIs0 = Currency.unwrap(key.currency0) == address(weth);
        Done memory done;

        int256 liquidityDelta;
        if (op.adding) {
            (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(key.toId());
            (uint256 amount0, uint256 amount1) =
                ethIs0 ? (op.ethDesired, op.tokensDesired) : (op.tokensDesired, op.ethDesired);
            done.liquidity = LiquidityAmounts.getLiquidityForAmounts(
                sqrtPriceX96,
                TickMath.getSqrtPriceAtTick(op.tickLower),
                TickMath.getSqrtPriceAtTick(op.tickUpper),
                amount0,
                amount1
            );
            if (done.liquidity == 0) revert NothingToAdd();
            liquidityDelta = int256(uint256(done.liquidity));
        } else {
            done.liquidity = op.liquidity;
            liquidityDelta = -int256(uint256(op.liquidity));
        }

        (BalanceDelta total, BalanceDelta fees) = poolManager.modifyLiquidity(
            key,
            ModifyLiquidityParams({
                tickLower: op.tickLower, tickUpper: op.tickUpper, liquidityDelta: liquidityDelta, salt: _salt(op.owner)
            }),
            ""
        );
        // `total` is what the caller owes (negative) or is owed, fees included; without them it is the position's own.
        BalanceDelta own = total - fees;
        (int128 ethOwn, int128 tokensOwn) = ethIs0 ? (own.amount0(), own.amount1()) : (own.amount1(), own.amount0());
        (int128 ethFee, int128 tokenFee) = ethIs0 ? (fees.amount0(), fees.amount1()) : (fees.amount1(), fees.amount0());
        done.eth = _abs(ethOwn);
        done.tokens = _abs(tokensOwn);
        done.ethFees = uint128(ethFee);
        done.tokenFees = uint128(tokenFee);
        if (done.eth < op.ethMin || done.tokens < op.tokensMin) revert PriceMoved();

        (Currency ethSide, Currency tokenSide) =
            ethIs0 ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        int128 ethNet = ethIs0 ? total.amount0() : total.amount1();
        int128 tokensNet = ethIs0 ? total.amount1() : total.amount0();

        // the coin side: straight between the wallet and the PoolManager
        if (tokensNet < 0) {
            poolManager.sync(tokenSide);
            IERC20(op.token).safeTransferFrom(op.owner, address(poolManager), uint128(-tokensNet));
            poolManager.settle();
        } else if (tokensNet > 0) {
            poolManager.take(tokenSide, op.owner, uint128(tokensNet));
        }

        // the ETH side: from the ETH sent, or as wrapped ETH
        if (ethNet < 0) {
            uint256 owed = uint128(-ethNet);
            poolManager.sync(ethSide);
            if (op.value > 0) {
                // never more than was offered, which is what was sent
                weth.deposit{value: owed}();
                IERC20(address(weth)).safeTransfer(address(poolManager), owed);
                done.ethUsed = owed;
            } else {
                IERC20(address(weth)).safeTransferFrom(op.owner, address(poolManager), owed);
            }
            poolManager.settle();
        } else if (ethNet > 0) {
            if (op.asEth) {
                poolManager.take(ethSide, address(this), uint128(ethNet));
                done.ethToUnwrap = uint128(ethNet);
            } else {
                poolManager.take(ethSide, op.owner, uint128(ethNet));
            }
        }
        return abi.encode(done);
    }

    // ---------------------------------------------------------------- views

    /// @notice Every position `owner` has, on any coin.
    function positionsOf(address owner) external view returns (Position[] memory list) {
        Ref[] storage refs = _ofOwner[owner];
        list = new Position[](refs.length);
        for (uint256 i; i < refs.length; ++i) {
            list[i] = _position(owner, refs[i].token, refs[i].tickLower, refs[i].tickUpper);
        }
    }

    /// @notice One position, as it stands now. All zeros where there is none.
    function positionOf(address owner, address token, int24 tickLower, int24 tickUpper)
        external
        view
        returns (Position memory)
    {
        return _position(owner, token, tickLower, tickUpper);
    }

    /// @notice How many positions `token`'s pool has through this contract.
    function positionCount(address token) external view returns (uint256) {
        return _ofToken[token].length;
    }

    /// @notice What the positions added here hold in `token`'s pool at its price now, ETH side and coin side: the
    /// pool's liquidity beyond the locked launch position (liquidity added some other way isn't known here).
    /// Counts `count` positions from `offset`; `positions` is how many there are in all.
    function addedTo(address token, uint256 offset, uint256 count)
        external
        view
        returns (uint256 eth, uint256 tokens, uint256 positions)
    {
        Ref[] storage refs = _ofToken[token];
        positions = refs.length;
        if (offset >= positions) return (0, 0, positions);
        PoolKey memory key = launcher.poolKeyOf(token);
        bool ethIs0 = Currency.unwrap(key.currency0) == address(weth);
        PoolId id = key.toId();
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(id);
        uint256 end = offset + count > positions ? positions : offset + count;
        for (uint256 i = offset; i < end; ++i) {
            Ref storage r = refs[i];
            uint128 liquidity = poolManager.getPositionLiquidity(id, _positionKey(r.who, r.tickLower, r.tickUpper));
            (uint256 amount0, uint256 amount1) = _amounts(sqrtPriceX96, r.tickLower, r.tickUpper, liquidity);
            eth += ethIs0 ? amount0 : amount1;
            tokens += ethIs0 ? amount1 : amount0;
        }
    }

    function _position(address owner, address token, int24 tickLower, int24 tickUpper)
        private
        view
        returns (Position memory p)
    {
        p.owner = owner;
        p.token = token;
        p.tickLower = tickLower;
        p.tickUpper = tickUpper;
        if (_ownerSlot[_id(owner, token, tickLower, tickUpper)] == 0) return p;
        PoolKey memory key = launcher.poolKeyOf(token);
        bool ethIs0 = Currency.unwrap(key.currency0) == address(weth);
        PoolId id = key.toId();
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(id);
        (uint128 liquidity, uint256 last0, uint256 last1) =
            poolManager.getPositionInfo(id, address(this), tickLower, tickUpper, _salt(owner));
        (uint256 inside0, uint256 inside1) = poolManager.getFeeGrowthInside(id, tickLower, tickUpper);
        uint256 fee0;
        uint256 fee1;
        unchecked {
            // fee growth counts up past the top of a uint256 and round again, as Uniswap keeps it
            fee0 = FullMath.mulDiv(inside0 - last0, liquidity, FixedPoint128.Q128);
            fee1 = FullMath.mulDiv(inside1 - last1, liquidity, FixedPoint128.Q128);
        }
        (uint256 amount0, uint256 amount1) = _amounts(sqrtPriceX96, tickLower, tickUpper, liquidity);
        p.liquidity = liquidity;
        (p.eth, p.tokens) = ethIs0 ? (amount0, amount1) : (amount1, amount0);
        (p.ethFees, p.tokenFees) = ethIs0 ? (fee0, fee1) : (fee1, fee0);
    }

    /// @dev What `liquidity` between two ticks holds at a price: all of one side when the price is outside them.
    function _amounts(uint160 sqrtPriceX96, int24 tickLower, int24 tickUpper, uint128 liquidity)
        private
        pure
        returns (uint256 amount0, uint256 amount1)
    {
        uint160 low = TickMath.getSqrtPriceAtTick(tickLower);
        uint160 high = TickMath.getSqrtPriceAtTick(tickUpper);
        uint160 at = sqrtPriceX96 < low ? low : sqrtPriceX96 > high ? high : sqrtPriceX96;
        amount0 = SqrtPriceMath.getAmount0Delta(at, high, liquidity, false);
        amount1 = SqrtPriceMath.getAmount1Delta(low, at, liquidity, false);
    }

    // ---------------------------------------------------------------- the lists

    /// @dev Keeps a position in the wallet's and the coin's list while it has liquidity, and out of them once empty.
    function _list(address owner, address token, int24 tickLower, int24 tickUpper) private {
        PoolId poolId = launcher.poolKeyOf(token).toId();
        uint128 liquidity = poolManager.getPositionLiquidity(poolId, _positionKey(owner, tickLower, tickUpper));
        bytes32 id = _id(owner, token, tickLower, tickUpper);
        bool listed = _ownerSlot[id] != 0;
        if (liquidity > 0 && !listed) {
            Ref memory ref = Ref({who: owner, token: token, tickLower: tickLower, tickUpper: tickUpper});
            _ofOwner[owner].push(ref);
            _ownerSlot[id] = _ofOwner[owner].length;
            _ofToken[token].push(ref);
            _tokenSlot[id] = _ofToken[token].length;
        } else if (liquidity == 0 && listed) {
            _drop(_ofOwner[owner], _ownerSlot, id);
            _drop(_ofToken[token], _tokenSlot, id);
        }
    }

    /// @dev Takes one entry out of a list by moving the last one into its place.
    function _drop(Ref[] storage refs, mapping(bytes32 => uint256) storage slots, bytes32 id) private {
        uint256 at = slots[id] - 1;
        uint256 last = refs.length - 1;
        if (at != last) {
            Ref memory moved = refs[last];
            refs[at] = moved;
            slots[_id(moved.who, moved.token, moved.tickLower, moved.tickUpper)] = at + 1;
        }
        refs.pop();
        delete slots[id];
    }

    function _id(address owner, address token, int24 tickLower, int24 tickUpper) private pure returns (bytes32) {
        return keccak256(abi.encode(owner, token, tickLower, tickUpper));
    }

    function _salt(address owner) private pure returns (bytes32) {
        return bytes32(uint256(uint160(owner)));
    }

    /// @dev The PoolManager's own key for a wallet's position here (Position.calculatePositionKey).
    function _positionKey(address owner, int24 tickLower, int24 tickUpper) private view returns (bytes32) {
        return keccak256(abi.encodePacked(address(this), tickLower, tickUpper, _salt(owner)));
    }

    function _abs(int128 x) private pure returns (uint256) {
        return x < 0 ? uint256(uint128(-x)) : uint256(uint128(x));
    }

    receive() external payable {
        if (msg.sender != address(weth)) revert OnlyWETH();
    }
}
