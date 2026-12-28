// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ProxyAdmin} from "@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol";
import {ITransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import {ChimiEthPayouts} from "../script/ChimiEthPayouts.sol";
import {ChimiFeeChoice} from "../script/ChimiFeeChoice.sol";
import {ChimiStack} from "../script/ChimiStack.sol";
import {WETH9} from "../script/testnet/WETH9.sol";
import {InstantErc20QuoteFactory} from "../src/InstantErc20QuoteFactory.sol";
import {MonLock} from "../src/MonLock.sol";
import {EthPaid} from "./EthPaid.sol";

interface IRouterEP {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

/// @dev A contract that accepts ETH, such as a multisig.
contract TakesEth {
    receive() external payable {}
}

/// @dev A contract with no way to receive ETH.
contract RefusesEth {}

/// @dev Forwards every ETH it receives somewhere else, as a wallet's sweeper would.
contract Sweeper {
    address internal immutable to;

    constructor(address to_) {
        to = to_;
    }

    receive() external payable {
        (bool ok,) = to.call{value: address(this).balance}("");
        ok;
    }
}

/// @dev A position manager that names no wrapped ETH.
contract NamesNoWeth {}

/// @notice Fees paid in ETH: the locker unwraps a creator's and the platform's share of wrapped ETH when it goes to a
///         plain wallet, and pays everyone else the way it always has. Both currency orders run, as in ChimiFull.
contract ChimiEthPayoutsTest is Test, EthPaid {
    address internal constant WETH_LOW = address(0x1000);
    address internal constant WETH_HIGH = 0xFFFFFfFfFffffFFfFFffFFFffFfFffFfFFFffFF0;
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint24 internal constant FEE = 10_000;

    event PaidInEth(address indexed to, uint256 amount);

    struct Stack {
        ChimiStack.Addresses a;
        InstantErc20QuoteFactory factory;
        MonLock locker;
        IERC20 weth;
        bool tokenIs0;
    }

    Stack internal lo;
    Stack internal hi;

    address internal platform = makeAddr("platform");
    address internal staking = makeAddr("staking");
    address internal creator = makeAddr("creator");
    address internal trader = makeAddr("trader");
    address internal stranger = makeAddr("stranger");

    function setUp() public {
        bytes memory wethCode = address(new WETH9()).code;
        vm.etch(WETH_LOW, wethCode);
        vm.etch(WETH_HIGH, wethCode);
        _deploy(lo, WETH_LOW, false);
        _deploy(hi, WETH_HIGH, true);
        vm.deal(creator, 100 ether);
        vm.deal(trader, 100 ether);
    }

    function _deploy(Stack storage s, address weth, bool tokenIs0) internal {
        ChimiStack.DeployParams memory p = ChimiStack.defaultParams(address(this));
        p.weth = weth;
        p.treasury = makeAddr("treasury");
        p.lpRecipient = platform;
        p.stakingPool = staking;
        s.a = ChimiStack.deploy(p);
        s.factory = InstantErc20QuoteFactory(payable(s.a.factory));
        s.locker = MonLock(payable(s.a.locker));
        s.weth = IERC20(weth);
        s.tokenIs0 = tokenIs0;
    }

    /// @dev A coin whose creator share is paid to `wallet`, with a 1 ETH buy waiting in its fees. Returns its position
    ///      and the creator's 70% of that buy's 1% fee.
    function _coinWithFees(Stack storage s, address wallet) internal returns (uint256 id, uint256 creatorCut) {
        vm.prank(creator);
        address token = s.factory.createTokenMemeInstantQuoteTo("Coin", "COIN", 0, wallet);
        id = s.factory.getPool(token).positionId;
        vm.prank(trader);
        IRouterEP(s.a.swapRouter02).exactInputSingle{value: 1 ether}(
            IRouterEP.ExactInputSingleParams(address(s.weth), token, FEE, trader, 1 ether, 0, 0)
        );
        creatorCut = 0.007 ether;
    }

    function _sweep(Stack storage s, uint256 id) internal returns (uint256 wethFee) {
        vm.prank(stranger);
        (uint256 a0, uint256 a1) = s.locker.collectFees(id);
        wethFee = s.tokenIs0 ? a1 : a0;
    }

    // ─── a plain wallet ───────────────────────────────────────────────────────────────────

    function test_a_plain_wallet_is_paid_in_eth_token_is_currency1() public {
        _checkPlainWallet(lo);
    }

    function test_a_plain_wallet_is_paid_in_eth_token_is_currency0() public {
        _checkPlainWallet(hi);
    }

    function _checkPlainWallet(Stack storage s) internal {
        (uint256 id, uint256 creatorCut) = _coinWithFees(s, creator);
        _mark(creator, platform);
        vm.expectEmit(true, false, false, false, address(s.locker));
        emit PaidInEth(creator, 0);
        vm.expectEmit(true, false, false, false, address(s.locker));
        emit PaidInEth(platform, 0);
        uint256 wethFee = _sweep(s, id);

        assertApproxEqAbs(wethFee, 0.01 ether, 10, "1% of the buy");
        assertApproxEqAbs(_ethPaid(creator), creatorCut, 10, "the creator's 70%, as ETH");
        assertEq(_ethPaid(creator), (wethFee * 7_000) / 10_000);
        assertEq(_ethPaid(platform), wethFee - _ethPaid(creator), "the platform's 30%, as ETH");
        assertEq(s.weth.balanceOf(creator), 0, "none of it is left wrapped");
        assertEq(s.weth.balanceOf(platform), 0);
        assertEq(s.weth.balanceOf(address(s.locker)), 0, "the locker keeps nothing");
        assertEq(address(s.locker).balance, 0);
    }

    function test_the_event_says_who_was_paid_how_much() public {
        (uint256 id,) = _coinWithFees(lo, creator);
        vm.recordLogs();
        uint256 wethFee = _sweep(lo, id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 seen;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter != address(lo.locker) || logs[i].topics[0] != PaidInEth.selector) continue;
            address to = address(uint160(uint256(logs[i].topics[1])));
            uint256 amount = abi.decode(logs[i].data, (uint256));
            if (to == creator) assertEq(amount, (wethFee * 7_000) / 10_000);
            else if (to == platform) assertEq(amount, wethFee - (wethFee * 7_000) / 10_000);
            else fail();
            seen++;
        }
        assertEq(seen, 2, "one for the creator, one for the platform");
    }

    // ─── a contract keeps getting wrapped ETH ─────────────────────────────────────────────

    function test_a_contract_that_takes_eth_still_gets_wrapped_eth() public {
        address wallet = address(new TakesEth());
        (uint256 id, uint256 creatorCut) = _coinWithFees(lo, wallet);
        _mark(wallet, platform);
        _sweep(lo, id);
        assertApproxEqAbs(lo.weth.balanceOf(wallet), creatorCut, 10, "wrapped, as before");
        assertEq(_ethPaid(wallet), 0);
        assertApproxEqAbs(_ethPaid(platform), 0.003 ether, 10, "the platform's wallet is a plain one: ETH");
    }

    function test_a_contract_that_refuses_eth_gets_wrapped_eth_and_the_sweep_goes_through() public {
        address wallet = address(new RefusesEth());
        (uint256 id, uint256 creatorCut) = _coinWithFees(lo, wallet);
        _sweep(lo, id);
        assertApproxEqAbs(lo.weth.balanceOf(wallet), creatorCut, 10);
        assertEq(wallet.balance, 0);
    }

    /// @dev A wallet that has handed itself to code (EIP-7702) reads as 23 bytes of code: 0xef0100 and the address it
    ///      delegates to. Some on GIWA Sepolia forward every ETH they receive, so they are paid as contracts are.
    function test_a_wallet_that_delegated_to_code_still_gets_wrapped_eth() public {
        address wallet = makeAddr("delegated");
        vm.etch(wallet, abi.encodePacked(hex"ef0100", address(new Sweeper(stranger))));
        (uint256 id, uint256 creatorCut) = _coinWithFees(lo, wallet);
        _mark(wallet, stranger);
        _sweep(lo, id);
        assertApproxEqAbs(lo.weth.balanceOf(wallet), creatorCut, 10, "wrapped, where a sweeper can't forward it");
        assertEq(_ethPaid(wallet), 0);
        assertEq(_ethPaid(stranger), 0, "nothing was forwarded");
    }

    function test_a_platform_that_is_a_contract_still_gets_wrapped_eth() public {
        address safe = address(new TakesEth());
        lo.locker.setDefaults(safe, lo.locker.defaultLockDuration());
        (uint256 id, uint256 creatorCut) = _coinWithFees(lo, creator);
        _mark(creator, safe);
        _sweep(lo, id);
        assertApproxEqAbs(_ethPaid(creator), creatorCut, 10, "the creator's wallet is a plain one: ETH");
        assertApproxEqAbs(lo.weth.balanceOf(safe), 0.003 ether, 10, "wrapped, as before");
        assertEq(_ethPaid(safe), 0);
    }

    // ─── nothing can hold up a sweep ──────────────────────────────────────────────────────

    /// @dev Address 9 has no code but can't be sent ETH with no data: it is a precompile that rejects the call and
    ///      burns all the gas it was given. The share is wrapped again and paid as the token, and the send is given no
    ///      gas, so a creator can't point their share there to make every sweep of their coin ruinous.
    function test_eth_that_cant_be_delivered_is_paid_as_wrapped_eth_and_burns_no_gas() public {
        address wallet = address(9);
        (uint256 id, uint256 creatorCut) = _coinWithFees(lo, wallet);
        _mark(wallet, platform);
        uint256 gasBefore = gasleft();
        _sweep(lo, id);
        assertLt(gasBefore - gasleft(), 600_000, "about what any sweep costs");
        assertApproxEqAbs(lo.weth.balanceOf(wallet), creatorCut, 10, "wrapped again and paid");
        assertEq(_ethPaid(wallet), 0);
        assertApproxEqAbs(_ethPaid(platform), 0.003 ether, 10, "the rest of the sweep went through");
        assertEq(address(lo.locker).balance, 0, "no ETH is stranded in the locker");
        assertEq(lo.weth.balanceOf(address(lo.locker)), 0);
    }

    function test_a_batch_pays_each_wallet_its_own_way() public {
        address wallet = address(new TakesEth());
        (uint256 a, uint256 cutA) = _coinWithFees(lo, creator);
        (uint256 b, uint256 cutB) = _coinWithFees(lo, wallet);
        uint256[] memory ids = new uint256[](2);
        ids[0] = a;
        ids[1] = b;
        _mark(creator, platform);
        lo.locker.collectFeesBatch(ids);
        assertApproxEqAbs(_ethPaid(creator), cutA, 10, "ETH to the plain wallet");
        assertApproxEqAbs(lo.weth.balanceOf(wallet), cutB, 10, "wrapped ETH to the contract");
        assertApproxEqAbs(_ethPaid(platform), 0.006 ether, 10, "both platform shares as ETH");
        assertEq(address(lo.locker).balance, 0);
        assertEq(lo.weth.balanceOf(address(lo.locker)), 0);
    }

    // ─── the rest of a sweep is what it was ───────────────────────────────────────────────

    function test_the_coin_side_still_burns_and_the_liquidity_stays() public {
        vm.prank(creator);
        address token = lo.factory.createTokenMemeInstantQuoteTo("Coin", "COIN", 0, creator);
        InstantErc20QuoteFactory.InstantQuotePool memory pool = lo.factory.getPool(token);
        vm.startPrank(trader);
        uint256 bought = IRouterEP(lo.a.swapRouter02).exactInputSingle{value: 1 ether}(
            IRouterEP.ExactInputSingleParams(address(lo.weth), token, FEE, trader, 1 ether, 0, 0)
        );
        IERC20(token).approve(lo.a.swapRouter02, bought);
        IRouterEP(lo.a.swapRouter02).exactInputSingle(
            IRouterEP.ExactInputSingleParams(token, address(lo.weth), FEE, trader, bought, 0, 0)
        );
        vm.stopPrank();

        uint256 deadBefore = IERC20(token).balanceOf(DEAD);
        vm.prank(stranger);
        (uint256 a0, uint256 a1) = lo.locker.collectFees(pool.positionId);
        a0;
        assertApproxEqAbs(a1, bought / 100, 1e6, "1% of the sale, in the coin");
        assertEq(IERC20(token).balanceOf(DEAD) - deadBefore, a1, "all of it burned");
        (,,,,,,, uint128 liquidity,,,,) = lo.locker.POSITION_MANAGER().positions(pool.positionId);
        assertEq(liquidity, pool.liquidity, "fees only: the locked liquidity is whole");
    }

    // ─── which token is unwrapped ─────────────────────────────────────────────────────────

    function test_the_locker_reads_wrapped_eth_from_its_position_manager() public {
        assertEq(lo.locker.WETH9(), WETH_LOW);
        assertEq(hi.locker.WETH9(), WETH_HIGH);
    }

    function test_a_position_manager_that_names_no_wrapped_eth_leaves_every_share_as_the_token() public {
        MonLock a = new MonLock(address(new NamesNoWeth()), platform, address(this), 365 days);
        assertEq(a.WETH9(), address(0));
        MonLock b = new MonLock(makeAddr("no code there"), platform, address(this), 365 days);
        assertEq(b.WETH9(), address(0));
    }

    // ─── the upgrade ──────────────────────────────────────────────────────────────────────

    function test_an_upgrade_in_place_keeps_every_lock_and_setting() public {
        (uint256 first,) = _coinWithFees(lo, creator);
        (uint256 second,) = _coinWithFees(lo, address(new TakesEth()));
        bytes32 before = ChimiEthPayouts.stateHash(address(lo.locker));
        bytes32 lockBefore = ChimiEthPayouts.lockHash(address(lo.locker), first);

        address impl = ChimiEthPayouts.deploy(address(lo.locker));
        assertEq(address(MonLock(payable(impl)).POSITION_MANAGER()), lo.a.nfpm, "built on the locker's own position manager");
        ChimiEthPayouts.wire(address(lo.locker), impl);

        assertEq(ChimiEthPayouts.stateHash(address(lo.locker)), before);
        assertEq(ChimiEthPayouts.lockHash(address(lo.locker), first), lockBefore);
        assertEq(lo.locker.lockedCount(), 2);
        assertEq(lo.locker.WETH9(), WETH_LOW);
        _mark(creator);
        _sweep(lo, first);
        _sweep(lo, second);
        assertApproxEqAbs(_ethPaid(creator), 0.007 ether, 10);
    }

    function test_only_the_owner_of_the_lockers_admin_can_upgrade_it() public {
        address impl = ChimiEthPayouts.deploy(address(lo.locker));
        ProxyAdmin admin = ProxyAdmin(ChimiFeeChoice.proxyAdmin(address(lo.locker)));
        assertEq(admin.owner(), address(this));
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        vm.prank(stranger);
        admin.upgradeAndCall(ITransparentUpgradeableProxy(address(lo.locker)), impl, "");
    }
}
