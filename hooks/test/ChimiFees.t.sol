// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {ChimiLauncher} from "../src/ChimiLauncher.sol";
import {ChimiHook} from "../src/ChimiHook.sol";
import {ChimiLocker} from "../src/ChimiLocker.sol";
import {ChimiRouter} from "../src/ChimiRouter.sol";
import {ChimiTokenFactory} from "../src/ChimiTokenFactory.sol";
import {WETH9} from "./WETH9.sol";
import {IWETH} from "../src/interfaces/IWETH.sol";
import {IChimiLauncher, IChimiRouter, IChimiTokenFactory} from "../src/interfaces/IChimi.sol";

/// @notice The fee system: 1% pool fee + 1% hook fee, both down-only; 70/15/10/5 split of every ETH fee;
/// coin-side pool fees burned; coin buybacks; the CHIMI flywheel; payouts in ETH; liquidity still locked.
contract ChimiFeesTest is Test {
    using StateLibrary for IPoolManager;

    uint256 constant SUPPLY = 1_000_000_000e18;
    address constant DEAD = 0x000000000000000000000000000000000000dEaD;
    address constant HOOK_ADDR = address(uint160(0x10000000000000000000000000000000000022Cc));

    address OWNER = makeAddr("owner");
    address TREASURY = makeAddr("treasury");
    address FLYWHEEL = makeAddr("chimi burner");
    address CREATOR = makeAddr("creator");
    address ALICE = makeAddr("alice");
    address KEEPER = makeAddr("keeper");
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
        vm.deal(CREATOR, 100 ether);
        vm.deal(ALICE, 100 ether);
        vm.deal(OWNER, 100 ether);
    }

    function _params(string memory sym) internal pure returns (ChimiLauncher.CreateParams memory) {
        return _params(sym, true);
    }

    function _params(string memory sym, bool burnOwnCoin)
        internal
        pure
        returns (ChimiLauncher.CreateParams memory)
    {
        return ChimiLauncher.CreateParams({
            name: sym,
            symbol: sym,
            metadataURI: "",
            startMcapWei: 30 ether,
            lockCliff: 0,
            lockVesting: 0,
            burnOwnCoin: burnOwnCoin,
            holderRewardBps: 0,
            antiSnipeSeconds: 0
        });
    }

    function _launch(address creator, string memory sym) internal returns (address token, PoolKey memory key) {
        return _launch(creator, sym, true);
    }

    function _launch(address creator, string memory sym, bool burnOwnCoin)
        internal
        returns (address token, PoolKey memory key)
    {
        vm.prank(creator);
        token = launcher.create(_params(sym, burnOwnCoin));
        key = launcher.poolKeyOf(token);
    }

    function _buy(address token, uint256 amount) internal returns (uint256) {
        vm.prank(ALICE);
        return router.buyExactIn{value: amount}(token, 0, ALICE, block.timestamp);
    }

    function _sell(address token, uint256 amount) internal returns (uint256 got) {
        vm.startPrank(ALICE);
        IERC20(token).approve(address(router), amount);
        got = router.sellExactIn(token, amount, 0, ALICE, block.timestamp);
        vm.stopPrank();
    }

    /// @dev Every quote claim the hook holds is owed to exactly one bucket.
    function _assertBooksBalance(PoolKey[] memory keys) internal view {
        uint256 owed = hook.protocolFees() + hook.flywheelFees();
        for (uint256 i; i < keys.length; ++i) {
            owed += hook.creatorFees(keys[i].toId()) + hook.burnFees(keys[i].toId());
        }
        assertEq(poolManager.balanceOf(address(hook), quote.toId()), owed, "hook claims != buckets");
    }

    function _one(PoolKey memory k) internal pure returns (PoolKey[] memory keys) {
        keys = new PoolKey[](1);
        keys[0] = k;
    }

    // ---------------------------------------------------------------- defaults

    function test_defaults() public {
        assertEq(hook.hookFeeBps(), 100);
        assertEq(hook.poolFee(), 10_000);
        assertEq(hook.keeper(), OWNER);
        assertEq(launcher.defaultCreatorShareBps(), 6000); // both boxes ticked
        (, PoolKey memory key) = _launch(CREATOR, "AAA");
        assertEq(key.fee, LPFeeLibrary.DYNAMIC_FEE_FLAG);
        (, uint16 share,,, uint16 burnBps,) = hook.launchConfig(key.toId());
        assertEq(share, 7000);
        assertEq(burnBps, 1000);
    }

    function test_noBurn_creatorTakes80() public {
        (address token, PoolKey memory key) = _launch(CREATOR, "NOB", false);
        (, uint16 share,,, uint16 burnBps,) = hook.launchConfig(key.toId());
        assertEq(share, 8000);
        assertEq(burnBps, 0);
        assertEq(launcher.getLaunch(token).creatorShareBps, 8000);
        vm.warp(block.timestamp + 61);
        uint256 bought = _buy(token, 1 ether);
        PoolId id = key.toId();
        assertEq(hook.creatorFees(id), 0.008 ether, "creator 80% of 1%");
        assertEq(hook.burnFees(id), 0, "no coin burn share");
        assertEq(hook.flywheelFees(), 0.0005 ether, "flywheel still 5%");
        assertEq(hook.protocolFees(), 0.0015 ether, "platform still 15%");
        vm.prank(CREATOR);
        vm.expectRevert(ChimiHook.NothingToSpend.selector);
        hook.buybackAndBurn(key, 0, 0);
        // the coin side of the pool fee is still burned
        _sell(token, bought / 2);
        (, uint256 burned) = locker.collectFees(key);
        assertGt(burned, 0);
        assertEq(IERC20(token).balanceOf(DEAD), burned);
        _assertBooksBalance(_one(key));
    }

    // ---------------------------------------------------------------- the split

    function test_buy_hookFeeSplits70_15_10_5() public {
        (address token, PoolKey memory key) = _launch(CREATOR, "AAA");
        vm.warp(block.timestamp + 61);
        _buy(token, 1 ether);
        PoolId id = key.toId();
        assertEq(hook.creatorFees(id), 0.007 ether, "creator 70% of 1%");
        assertEq(hook.burnFees(id), 0.001 ether, "burn 10% of 1%");
        assertEq(hook.flywheelFees(), 0.0005 ether, "flywheel 5% of 1%");
        assertEq(hook.protocolFees(), 0.0015 ether, "platform 15% of 1%");
        _assertBooksBalance(_one(key));
    }

    function test_poolFee_collectedAndSplitTheSameWay() public {
        (address token, PoolKey memory key) = _launch(CREATOR, "AAA");
        vm.warp(block.timestamp + 61);
        _buy(token, 1 ether);
        PoolId id = key.toId();
        uint256 creatorBefore = hook.creatorFees(id);

        uint128 liqBefore = poolManager.getLiquidity(id);
        (uint256 quoteToHook, uint256 burned) = locker.collectFees(key);
        // 1% of what reached the pool (0.99 after the hook fee); v4 rounds the fee up per step
        assertApproxEqAbs(quoteToHook, 0.0099 ether, 2, "pool fee on the ETH side");
        assertEq(burned, 0, "no sells yet, nothing on the coin side");
        assertEq(poolManager.getLiquidity(id), liqBefore, "collect must not move liquidity");
        assertApproxEqAbs(hook.creatorFees(id) - creatorBefore, (quoteToHook * 7000) / 10_000, 1);
        _assertBooksBalance(_one(key));

        // a second collect right away has nothing left
        (uint256 q2, uint256 b2) = locker.collectFees(key);
        assertEq(q2 + b2, 0);
    }

    function test_sell_coinSidePoolFeeIsBurned() public {
        (address token, PoolKey memory key) = _launch(CREATOR, "AAA");
        vm.warp(block.timestamp + 61);
        uint256 bought = _buy(token, 1 ether);
        locker.collectFees(key);
        _sell(token, bought / 2);
        uint256 deadBefore = IERC20(token).balanceOf(DEAD);
        (, uint256 burned) = locker.collectFees(key);
        assertApproxEqAbs(burned, (bought / 2) / 100, 2, "1% of the coins sold");
        assertEq(IERC20(token).balanceOf(DEAD) - deadBefore, burned, "coins went to 0xdead");
        _assertBooksBalance(_one(key));
    }

    function test_claimsPayPlainWalletsInEth() public {
        (address token, PoolKey memory key) = _launch(CREATOR, "AAA");
        vm.warp(block.timestamp + 61);
        _buy(token, 1 ether);
        locker.collectFees(key);
        uint256 c = hook.creatorFees(key.toId());
        uint256 p = hook.protocolFees();
        uint256 creatorBefore = CREATOR.balance;
        vm.expectEmit(true, false, false, true, address(hook));
        emit ChimiHook.PaidInEth(CREATOR, c);
        vm.prank(STRANGER); // anyone may push a claim; the money only ever goes to its owner
        hook.claimCreatorFees(key);
        vm.prank(STRANGER);
        hook.claimProtocolFees();
        assertEq(CREATOR.balance - creatorBefore, c, "creator paid in ETH");
        assertEq(TREASURY.balance, p, "platform paid in ETH");
        assertEq(weth.balanceOf(CREATOR) + weth.balanceOf(TREASURY), 0, "nothing left wrapped");
        assertEq(address(hook).balance, 0, "the hook keeps no ETH");
        assertEq(hook.claimCreatorFees(key), 0, "a second claim pays nothing");
        _assertBooksBalance(_one(key));
    }

    function test_oneClaimSweepsThePoolFeesToo() public {
        (address token, PoolKey memory key) = _launch(CREATOR, "AAA");
        vm.warp(block.timestamp + 61);
        _buy(token, 1 ether);
        // nobody swept the pool: only the hook's fee is booked so far
        assertEq(hook.creatorFees(key.toId()), 0.007 ether, "70% of the 1% hook fee");
        uint256 before = CREATOR.balance;
        vm.prank(STRANGER);
        uint256 paid = hook.claimCreatorFees(key);
        // 70% of the hook fee (0.01) and 70% of the pool fee (1% of the 0.99 that reached the pool)
        assertApproxEqAbs(paid, 0.007 ether + (0.0099 ether * 7000) / 10_000, 2, "both fees in one claim");
        assertEq(CREATOR.balance - before, paid);
        (uint256 q,) = locker.collectFees(key);
        assertEq(q, 0, "nothing left to sweep");
        _assertBooksBalance(_one(key));
    }

    function test_claimsPayContractsInWrappedEth() public {
        // a creator that is a contract (a multisig, a splitter) gets the token, as on Chimi's lockers
        ContractCreator maker = new ContractCreator(launcher);
        vm.deal(address(maker), 1 ether);
        (address token, PoolKey memory key) = maker.launch(_params("CTR"));
        vm.warp(block.timestamp + 61);
        _buy(token, 1 ether);
        locker.collectFees(key);
        uint256 c = hook.creatorFees(key.toId());
        assertGt(c, 0);
        uint256 ethBefore = address(maker).balance;
        hook.claimCreatorFees(key);
        assertEq(weth.balanceOf(address(maker)), c, "paid as wrapped ETH");
        assertEq(address(maker).balance, ethBefore, "no ETH pushed at a contract");
        _assertBooksBalance(_one(key));
    }

    function test_aRefusedEthPaymentFallsBackToWrappedEth() public {
        // an address with no code that still refuses ETH (a precompile): the share is paid as the token instead
        address refuses = address(9);
        vm.prank(OWNER);
        hook.setTreasury(refuses);
        (address token, PoolKey memory key) = _launch(CREATOR, "AAA");
        vm.warp(block.timestamp + 61);
        _buy(token, 1 ether);
        uint256 p = hook.protocolFees();
        assertGt(p, 0);
        hook.claimProtocolFees();
        assertEq(weth.balanceOf(refuses), p, "paid as wrapped ETH");
        assertEq(address(hook).balance, 0, "the hook keeps no ETH");
        assertEq(hook.protocolFees(), 0);
        _assertBooksBalance(_one(key));
    }

    function test_flywheelGoesToTheBurnerAsWrappedEth() public {
        (address token, PoolKey memory key) = _launch(CREATOR, "AAA");
        vm.warp(block.timestamp + 61);
        _buy(token, 2 ether);
        locker.collectFees(key);
        uint256 waiting = hook.flywheelFees();
        assertApproxEqAbs(waiting, (0.02 ether + 0.0198 ether) * 500 / 10_000, 2, "5% of both fees");

        vm.prank(STRANGER); // anyone may send it; it only ever goes to the burner
        assertEq(hook.sendFlywheel(), waiting);
        assertEq(weth.balanceOf(FLYWHEEL), waiting, "the burner holds it as wrapped ETH");
        assertEq(hook.flywheelFees(), 0);
        assertEq(hook.flywheelSent(), waiting);
        assertEq(hook.sendFlywheel(), 0, "nothing more to send");
        _assertBooksBalance(_one(key));
    }

    function test_onlyTheOwnerMovesTheFlywheelAndTreasury() public {
        vm.prank(STRANGER);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, STRANGER));
        hook.setFlywheel(STRANGER);
        vm.startPrank(OWNER);
        vm.expectRevert(ChimiHook.ZeroAddress.selector);
        hook.setFlywheel(address(0));
        hook.setFlywheel(KEEPER);
        vm.stopPrank();
        assertEq(hook.flywheel(), KEEPER);
    }

    // ---------------------------------------------------------------- down only

    function test_feesOnlyGoDown() public {
        vm.prank(STRANGER);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, STRANGER));
        hook.lowerHookFee(50);

        vm.startPrank(OWNER);
        vm.expectRevert(ChimiHook.FeeNotLowered.selector);
        hook.lowerHookFee(100);
        hook.lowerHookFee(50);
        vm.expectRevert(ChimiHook.FeeNotLowered.selector);
        hook.lowerHookFee(60);
        vm.expectRevert(ChimiHook.FeeNotLowered.selector);
        hook.lowerPoolFee(10_000);
        hook.lowerPoolFee(5000);
        vm.expectRevert(ChimiHook.FeeNotLowered.selector);
        hook.lowerPoolFee(7000);
        hook.lowerPoolFee(0);
        hook.lowerHookFee(0);
        vm.stopPrank();

        (address token, PoolKey memory key) = _launch(CREATOR, "ZERO");
        vm.warp(block.timestamp + 61);
        _buy(token, 1 ether);
        assertEq(hook.creatorFees(key.toId()), 0, "no hook fee at 0");
        (uint256 q,) = locker.collectFees(key);
        assertEq(q, 0, "no pool fee at 0");
    }

    function test_lowerFees_applyToExistingCoins() public {
        (address token, PoolKey memory key) = _launch(CREATOR, "AAA");
        vm.warp(block.timestamp + 61);
        uint256 quoteAt2 = router.quoteBuyExactIn(token, 1 ether);
        vm.startPrank(OWNER);
        hook.lowerHookFee(50);
        hook.lowerPoolFee(5000);
        vm.stopPrank();
        uint256 quoteAtHalf = router.quoteBuyExactIn(token, 1 ether);
        assertGt(quoteAtHalf, quoteAt2, "lower fees buy more");
        _buy(token, 1 ether);
        assertEq(hook.creatorFees(key.toId()), 0.0035 ether, "70% of 0.5%");
        (uint256 q,) = locker.collectFees(key);
        assertApproxEqAbs(q, 0.004975 ether, 2, "0.5% of 0.995");
    }

    // ---------------------------------------------------------------- liquidity stays locked

    function test_onlyLockerCanBookPoolFees_and_unknownPositionsRevert() public {
        (, PoolKey memory key) = _launch(CREATOR, "AAA");
        vm.prank(STRANGER);
        vm.expectRevert(ChimiHook.OnlyLocker.selector);
        hook.accrueLpFee(key, 1 ether);

        PoolKey memory fake = key;
        fake.tickSpacing = 60;
        vm.expectRevert(ChimiLocker.UnknownPosition.selector);
        locker.collectFees(fake);
    }

    // ---------------------------------------------------------------- burns

    function test_buybackAndBurn_creatorOrKeeperOnly() public {
        (address token, PoolKey memory key) = _launch(CREATOR, "AAA");
        vm.warp(block.timestamp + 61);
        _buy(token, 2 ether);
        locker.collectFees(key);
        PoolId id = key.toId();
        uint256 waiting = hook.burnFees(id);
        assertGt(waiting, 0);

        vm.prank(STRANGER);
        vm.expectRevert(ChimiHook.NotKeeper.selector);
        hook.buybackAndBurn(key, 0, 0);

        vm.prank(CREATOR);
        vm.expectRevert(ChimiHook.TooLittleOut.selector);
        hook.buybackAndBurn(key, 0, type(uint256).max);

        uint256 deadBefore = IERC20(token).balanceOf(DEAD);
        uint256 supplyInPool = IERC20(token).balanceOf(address(poolManager));
        vm.prank(CREATOR);
        uint256 burned = hook.buybackAndBurn(key, 0, 1);
        assertGt(burned, 0);
        assertEq(IERC20(token).balanceOf(DEAD) - deadBefore, burned);
        assertEq(supplyInPool - IERC20(token).balanceOf(address(poolManager)), burned, "came out of the pool");
        assertEq(hook.burnFees(id), 0);
        assertEq(hook.coinBurned(id), burned);
        _assertBooksBalance(_one(key));

        vm.prank(CREATOR);
        vm.expectRevert(ChimiHook.NothingToSpend.selector);
        hook.buybackAndBurn(key, 0, 0);
    }

    // ---------------------------------------------------------------- launch preview

    function test_quoteLaunch_countsBothFees() public {
        ChimiLauncher.CreateParams memory p = _params("PRE");
        (,,, uint256 previewTokens) = launcher.quoteLaunch(p, CREATOR, 0.5 ether);
        vm.prank(CREATOR);
        address token = launcher.create{value: 0.5 ether}(p);
        uint256 got = IERC20(token).balanceOf(CREATOR);
        assertApproxEqRel(got, previewTokens, 1e14, "preview within 0.01% of the first buy");
    }

    function testFuzz_booksAlwaysBalance(uint96 buyWei, uint8 sellPct, bool burnOwnCoin) public {
        uint256 buyAmt = bound(uint256(buyWei), 0.001 ether, 20 ether);
        (address token, PoolKey memory key) = _launch(CREATOR, "FZZ", burnOwnCoin);
        vm.warp(block.timestamp + 61);
        uint256 bought = _buy(token, buyAmt);
        _sell(token, (bought * bound(uint256(sellPct), 1, 100)) / 100);
        locker.collectFees(key);
        _assertBooksBalance(_one(key));
        if (hook.burnFees(key.toId()) > 0) {
            vm.prank(CREATOR);
            hook.buybackAndBurn(key, 0, 0);
        }
        hook.claimCreatorFees(key);
        hook.claimProtocolFees();
        _assertBooksBalance(_one(key));
    }
}

/// @dev A creator that is a contract, for the wrapped-ETH payout path.
contract ContractCreator {
    ChimiLauncher internal immutable launcher;

    constructor(ChimiLauncher launcher_) {
        launcher = launcher_;
    }

    function launch(ChimiLauncher.CreateParams memory p) external returns (address token, PoolKey memory key) {
        token = launcher.create(p);
        key = launcher.poolKeyOf(token);
    }

    receive() external payable {}
}
