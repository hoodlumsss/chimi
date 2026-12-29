// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, Vm} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {ChimiLauncher} from "../src/ChimiLauncher.sol";
import {ChimiHook} from "../src/ChimiHook.sol";
import {ChimiLocker} from "../src/ChimiLocker.sol";
import {ChimiRouter} from "../src/ChimiRouter.sol";
import {ChimiToken} from "../src/ChimiToken.sol";
import {ChimiTokenFactory} from "../src/ChimiTokenFactory.sol";
import {WETH9} from "./WETH9.sol";
import {LaunchMath} from "../src/libraries/LaunchMath.sol";
import {IWETH} from "../src/interfaces/IWETH.sol";
import {IChimiLauncher, IChimiRouter, IChimiTokenFactory} from "../src/interfaces/IChimi.sol";

/// @dev Code put at the locker's address to try to pull the launch liquidity out.
contract LockerBreaker is IUnlockCallback {
    IPoolManager public immutable poolManager;

    constructor(IPoolManager pm) {
        poolManager = pm;
    }

    function breakOut(PoolKey calldata key, int24 tickLower, int24 tickUpper, uint128 liquidity) external {
        poolManager.unlock(abi.encode(key, tickLower, tickUpper, liquidity));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        (PoolKey memory key, int24 tickLower, int24 tickUpper, uint128 liquidity) =
            abi.decode(data, (PoolKey, int24, int24, uint128));
        poolManager.modifyLiquidity(
            key,
            ModifyLiquidityParams({
                tickLower: tickLower,
                tickUpper: tickUpper,
                liquidityDelta: -int256(uint256(liquidity)),
                salt: bytes32(0)
            }),
            ""
        );
        return "";
    }
}

/// @dev Somebody else's liquidity: a position of its own in a launched coin's pool, paid for and paid out by the caller.
contract OutsideLP is IUnlockCallback {
    IPoolManager public immutable poolManager;

    constructor(IPoolManager pm) {
        poolManager = pm;
    }

    /// @return amount0 and amount1 as the caller sees them: negative paid in, positive paid out.
    function modify(PoolKey calldata key, int24 tickLower, int24 tickUpper, int256 liquidityDelta)
        external
        returns (int256 amount0, int256 amount1)
    {
        return abi.decode(
            poolManager.unlock(abi.encode(msg.sender, key, tickLower, tickUpper, liquidityDelta)), (int256, int256)
        );
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(poolManager), "not the pool manager");
        (address who, PoolKey memory key, int24 tickLower, int24 tickUpper, int256 liquidityDelta) =
            abi.decode(data, (address, PoolKey, int24, int24, int256));
        (BalanceDelta delta,) = poolManager.modifyLiquidity(
            key,
            ModifyLiquidityParams({
                tickLower: tickLower, tickUpper: tickUpper, liquidityDelta: liquidityDelta, salt: bytes32(0)
            }),
            ""
        );
        _square(key.currency0, who, delta.amount0());
        _square(key.currency1, who, delta.amount1());
        return abi.encode(int256(delta.amount0()), int256(delta.amount1()));
    }

    function _square(Currency currency, address who, int128 amount) private {
        if (amount < 0) {
            poolManager.sync(currency);
            IERC20(Currency.unwrap(currency)).transferFrom(who, address(poolManager), uint128(-amount));
            poolManager.settle();
        } else if (amount > 0) {
            poolManager.take(currency, who, uint128(amount));
        }
    }
}

/// @notice A whole launch on a local v4 core: launch, buy, sell, claim, and prove the liquidity lock. No fork.
contract ChimiLaunchTest is Test {
    uint256 constant SUPPLY = 1_000_000_000e18;
    int24 constant SPACING = 200;
    // Permission bits for ChimiHook.getHookPermissions(), same mask the Base Sepolia tests mine.
    address constant HOOK_ADDR = address(uint160(0x10000000000000000000000000000000000022Cc));

    address OWNER = makeAddr("owner");
    address TREASURY = makeAddr("treasury");
    address FLYWHEEL = makeAddr("chimi burner");
    address CREATOR = makeAddr("creator");
    address ALICE = makeAddr("alice");

    IPoolManager poolManager;
    WETH9 weth;
    ChimiLauncher launcher;
    ChimiHook hook;
    ChimiLocker locker;
    ChimiRouter router;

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
        hook = ChimiHook(payable(HOOK_ADDR));
        router = new ChimiRouter(poolManager, IWETH(address(weth)), IChimiLauncher(address(launcher)));
        vm.prank(OWNER);
        launcher.setModules(hook, IChimiTokenFactory(address(factory)), IChimiRouter(address(router)));

        vm.deal(CREATOR, 100 ether);
        vm.deal(ALICE, 100 ether);
    }

    function _params(uint256 firstBuyMcap) internal pure returns (ChimiLauncher.CreateParams memory) {
        return ChimiLauncher.CreateParams({
            name: "Chimi Test",
            symbol: "CHT",
            metadataURI: "ipfs://chimi-test",
            startMcapWei: firstBuyMcap,
            lockCliff: 0,
            lockVesting: 0,
            burnOwnCoin: true,
            holderRewardBps: 0,
            antiSnipeSeconds: 0
        });
    }

    function _launch(uint256 firstBuyEth) internal returns (address token, PoolKey memory key) {
        // creationFee() is an external call; evaluate it before prank or it consumes the prank.
        uint256 value = firstBuyEth + launcher.creationFee();
        vm.prank(CREATOR);
        token = launcher.create{value: value}(_params(30 ether));
        key = launcher.poolKeyOf(token);
    }

    function test_theCoinIsAPlainFixedSupplyToken() public {
        (address token,) = _launch(0);
        ChimiToken plain = ChimiToken(payable(token));
        assertEq(plain.name(), "Chimi Test");
        assertEq(plain.symbol(), "CHT");
        assertEq(plain.decimals(), 18);
        assertEq(plain.totalSupply(), SUPPLY);
        assertEq(plain.owner(), address(launcher));
        assertEq(address(hook.weth()), address(weth));
        assertEq(hook.flywheel(), FLYWHEEL);
    }

    function test_everyTradeReportsTheTraderTheAmountsAndThePriceAfter() public {
        (address token, PoolKey memory key) = _launch(0);
        vm.warp(block.timestamp + 61);
        assertEq(PoolId.unwrap(launcher.poolIdOf(token)), PoolId.unwrap(key.toId()));

        vm.recordLogs();
        vm.prank(ALICE);
        uint256 got = router.buyExactIn{value: 1 ether}(token, 0, ALICE, block.timestamp);
        (uint160 priceAfterBuy,) = launcher.slot0Of(token);
        _assertSwapLog(token, ALICE, true, 1 ether, got, priceAfterBuy);

        vm.startPrank(ALICE);
        IERC20(token).approve(address(router), got);
        vm.recordLogs();
        uint256 eth = router.sellExactIn(token, got, 0, ALICE, block.timestamp);
        vm.stopPrank();
        (uint160 priceAfterSell,) = launcher.slot0Of(token);
        assertTrue(priceAfterSell != priceAfterBuy);
        _assertSwapLog(token, ALICE, false, got, eth, priceAfterSell);
    }

    function _assertSwapLog(address token, address trader, bool buy, uint256 amountIn, uint256 amountOut, uint160 price)
        internal
    {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 sig = keccak256("ChimiSwap(address,address,bool,uint256,uint256,uint160)");
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(router) || logs[i].topics[0] != sig) continue;
            assertEq(logs[i].topics[1], bytes32(uint256(uint160(token))));
            assertEq(logs[i].topics[2], bytes32(uint256(uint160(trader))));
            (bool b, uint256 aIn, uint256 aOut, uint160 p) = abi.decode(logs[i].data, (bool, uint256, uint256, uint160));
            assertEq(b, buy);
            assertEq(aIn, amountIn);
            assertEq(aOut, amountOut);
            assertEq(p, price, "the price right after the trade");
            return;
        }
        fail("no ChimiSwap log");
    }

    function test_reservesAreTheLockedPositionsTwoSides() public {
        (address token,) = _launch(0);
        (uint256 eth, uint256 coins) = launcher.reservesOf(token);
        assertEq(eth, 0, "no ETH before the first buy");
        assertApproxEqRel(coins, SUPPLY, 1e12, "the whole supply");

        vm.warp(block.timestamp + 61);
        vm.prank(ALICE);
        uint256 got = router.buyExactIn{value: 1 ether}(token, 0, ALICE, block.timestamp);
        (eth, coins) = launcher.reservesOf(token);
        // 1% to the hook, then the pool keeps 1% of the rest as its fee: 0.99 * 0.99 reaches the position
        assertApproxEqRel(eth, 0.9801 ether, 1e12, "ETH side");
        assertApproxEqRel(coins, SUPPLY - got, 1e12, "coin side");

        vm.expectRevert(ChimiLauncher.UnknownToken.selector);
        launcher.reservesOf(address(0xBEEF));
    }

    /// @dev Alice buys coins, wraps ETH, and puts both into a position of her own around the price.
    function _aliceAdds(address token, PoolKey memory key, OutsideLP lp)
        internal
        returns (int24 lower, int24 upper, uint128 added)
    {
        vm.prank(ALICE);
        router.buyExactIn{value: 10 ether}(token, 0, ALICE, block.timestamp);
        (, int24 tick) = launcher.slot0Of(token);
        // The nearest tick the pool allows at or below the price, then 2,000 ticks (about 22%) either side.
        int24 floor = (tick / SPACING) * SPACING;
        if (tick < 0 && tick % SPACING != 0) floor -= SPACING;
        (lower, upper) = (floor - 2000, floor + 2000);
        added = launcher.liquidityOf(token) / 4;

        vm.startPrank(ALICE);
        weth.deposit{value: 20 ether}();
        IERC20(address(weth)).approve(address(lp), type(uint256).max);
        IERC20(token).approve(address(lp), type(uint256).max);
        (int256 paid0, int256 paid1) = lp.modify(key, lower, upper, int256(uint256(added)));
        vm.stopPrank();
        assertLt(paid0, 0, "paid in one side");
        assertLt(paid1, 0, "paid in the other");
    }

    function test_anyoneCanAddLiquidityEarnThePoolFeeAndTakeItOut() public {
        (address token, PoolKey memory key) = _launch(0);
        vm.warp(block.timestamp + 61);
        OutsideLP lp = new OutsideLP(poolManager);
        uint128 locked = launcher.liquidityOf(token);
        (int24 lower, int24 upper, uint128 added) = _aliceAdds(token, key, lp);

        (uint128 hers,,) = StateLibrary.getPositionInfo(poolManager, key.toId(), address(lp), lower, upper, bytes32(0));
        assertEq(hers, added, "her position");
        assertEq(StateLibrary.getLiquidity(poolManager, key.toId()), uint256(locked) + added, "both in range");
        assertEq(launcher.liquidityOf(token), locked, "the locked position is still only the launch's");

        // Trades both ways: a buy pays the pool's fee in ETH, a sale pays it in the coin.
        vm.startPrank(CREATOR);
        uint256 bought = router.buyExactIn{value: 2 ether}(token, 0, CREATOR, block.timestamp);
        IERC20(token).approve(address(router), bought);
        router.sellExactIn(token, bought, 0, CREATOR, block.timestamp);
        vm.stopPrank();

        // A zero change pays out just the fee her liquidity earned.
        vm.prank(ALICE);
        (int256 fee0, int256 fee1) = lp.modify(key, lower, upper, 0);
        assertGt(fee0, 0, "pool fee, one side");
        assertGt(fee1, 0, "pool fee, the other");

        // The launch's own position earned the rest: the locker still collects it.
        (uint256 quoteToHook, uint256 tokensBurned) = locker.collectFees(key);
        assertGt(quoteToHook, 0, "the locked position's ETH fee");
        assertGt(tokensBurned, 0, "the locked position's coin fee, burned");

        uint256 coinsBefore = IERC20(token).balanceOf(ALICE);
        uint256 wethBefore = weth.balanceOf(ALICE);
        vm.prank(ALICE);
        lp.modify(key, lower, upper, -int256(uint256(added)));
        assertGt(IERC20(token).balanceOf(ALICE), coinsBefore, "coins back");
        assertGt(weth.balanceOf(ALICE), wethBefore, "ETH back");
        (hers,,) = StateLibrary.getPositionInfo(poolManager, key.toId(), address(lp), lower, upper, bytes32(0));
        assertEq(hers, 0, "all of it out");
        assertEq(StateLibrary.getLiquidity(poolManager, key.toId()), locked, "the launch liquidity is what is left");
    }

    function test_outsideLiquidityLeavesTheLaunchLiquidityLocked() public {
        (address token, PoolKey memory key) = _launch(0);
        vm.warp(block.timestamp + 61);
        _aliceAdds(token, key, new OutsideLP(poolManager));

        (int24 lower, int24 upper,) = locker.positions(key.toId());
        uint128 locked = launcher.liquidityOf(token);
        vm.etch(address(locker), address(new LockerBreaker(poolManager)).code);
        vm.expectRevert();
        LockerBreaker(address(locker)).breakOut(key, lower, upper, locked);
    }

    function test_liquidityIsTheLockedPositions() public {
        (address token,) = _launch(0);
        uint128 liquidity = launcher.liquidityOf(token);
        assertGt(liquidity, 0, "the locked launch position");
        // nobody else can add any, so it stays what the launch put in
        vm.warp(block.timestamp + 61);
        vm.prank(ALICE);
        router.buyExactIn{value: 1 ether}(token, 0, ALICE, block.timestamp);
        assertEq(launcher.liquidityOf(token), liquidity);

        vm.expectRevert(ChimiLauncher.UnknownToken.selector);
        launcher.liquidityOf(address(0xBEEF));
    }

    function test_launchBuySellLockAndClaim() public {
        (address predicted,,,) = launcher.quoteLaunch(_params(30 ether), CREATOR, 0);
        (address token, PoolKey memory key) = _launch(0);
        assertEq(token, predicted, "quoteLaunch address mismatch");

        (uint160 sqrtPrice,) = launcher.slot0Of(token);
        assertGt(sqrtPrice, 0, "v4 pool was not initialized");
        // The position sits in the pool. Rounding dust (sub-wei scale) stays in the locker.
        uint256 inPool = IERC20(token).balanceOf(address(poolManager));
        uint256 dust = IERC20(token).balanceOf(address(locker));
        assertEq(inPool + dust, SUPPLY, "launch supply is not in the pool");
        assertLt(dust, 1e12, "locker dust is not bounded");

        // Inside the window a buy past the 1% cap reverts in the token. A small one does not.
        vm.prank(ALICE);
        vm.expectRevert();
        router.buyExactIn{value: 0.5 ether}(token, 0, ALICE, block.timestamp);
        vm.prank(ALICE);
        uint256 small = router.buyExactIn{value: 0.05 ether}(token, 0, ALICE, block.timestamp);
        assertGt(small, 0);
        assertLe(IERC20(token).balanceOf(ALICE), SUPPLY / 100);

        vm.warp(block.timestamp + 61);
        uint256 quoted = router.quoteBuyExactIn(token, 1 ether);
        vm.prank(ALICE);
        uint256 bought = router.buyExactIn{value: 1 ether}(token, 0, ALICE, block.timestamp);
        assertEq(bought, quoted, "quote != buy");

        uint256 sellIn = bought / 2;
        uint256 quotedSell = router.quoteSellExactIn(token, sellIn);
        uint256 ethBefore = ALICE.balance;
        vm.startPrank(ALICE);
        IERC20(token).approve(address(router), sellIn);
        uint256 got = router.sellExactIn(token, sellIn, 0, ALICE, block.timestamp);
        vm.stopPrank();
        assertEq(got, quotedSell, "quote != sell");
        assertEq(ALICE.balance - ethBefore, got);
        assertGt(got, 0);

        locker.collectFees(key); // the pool's own fees, booked with the hook's
        uint256 creatorOwed = hook.creatorFees(key.toId());
        uint256 protocolOwed = hook.protocolFees();
        assertGt(creatorOwed, 0);
        assertGt(protocolOwed, 0);
        uint256 creatorEthBefore = CREATOR.balance;
        hook.claimCreatorFees(key);
        hook.claimProtocolFees();
        assertEq(CREATOR.balance - creatorEthBefore, creatorOwed, "creator paid in ETH");
        assertEq(TREASURY.balance, protocolOwed, "platform paid in ETH");

        vm.expectRevert(ChimiLocker.OnlyLauncher.selector);
        locker.lockLaunchLiquidity(key, 0, SPACING, 1);

        bool tokenIs0 = token < address(weth);
        (uint160 sqrtStart, int24 startTick) = LaunchMath.startState(30 ether, SUPPLY, tokenIs0, SPACING);
        (int24 lo, int24 up, uint128 liq) = LaunchMath.launchPosition(sqrtStart, startTick, tokenIs0, SPACING, SUPPLY);
        LockerBreaker impl = new LockerBreaker(poolManager);
        vm.etch(address(locker), address(impl).code);
        vm.expectRevert();
        LockerBreaker(address(locker)).breakOut(key, lo, up, liq);
    }

    function test_factoryPredictMatchesCreate() public {
        address[] memory exempt = new address[](6);
        exempt[0] = address(poolManager);
        exempt[1] = address(locker);
        exempt[2] = address(hook);
        exempt[3] = address(launcher);
        exempt[4] = 0x000000000000000000000000000000000000dEaD;
        exempt[5] = address(launcher.creatorLock());
        bytes32 salt = keccak256(abi.encodePacked(CREATOR, uint256(0)));
        ChimiTokenFactory factory = ChimiTokenFactory(address(launcher.factory()));
        address predicted =
            factory.predictToken(salt, "Chimi Test", "CHT", address(launcher), address(launcher), SUPPLY, exempt);
        (address quoted,,,) = launcher.quoteLaunch(_params(30 ether), CREATOR, 0);
        vm.prank(CREATOR);
        address token = launcher.create{value: 0}(_params(30 ether));
        assertEq(token, predicted, "factory predict != create");
        assertEq(token, quoted, "quoteLaunch != create");
    }

    function test_windowArmsAfterFirstBuy() public {
        (address token,) = _launch(1 ether);
        assertGt(IERC20(token).balanceOf(CREATOR), SUPPLY / 100, "first buy was not exempt");
        assertEq(ChimiToken(token).windowEnd(), uint64(block.timestamp) + 60);
        assertEq(ChimiToken(token).windowMaxWallet(), SUPPLY / 100);
    }
}
