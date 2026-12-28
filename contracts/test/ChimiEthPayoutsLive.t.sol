// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ChimiEthPayouts} from "../script/ChimiEthPayouts.sol";
import {ChimiFeeChoice} from "../script/ChimiFeeChoice.sol";
import {ChimiPadV4} from "../src/ChimiPadV4.sol";
import {MonLock} from "../src/MonLock.sol";
import {MonLockProxyInit} from "../src/MonLockProxyInit.sol";

interface IRouterEPL {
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

interface IOwnedEPL {
    function owner() external view returns (address);
}

/// @notice Fees paid in ETH on the lockers live on GIWA Sepolia, on a fork. Until deployments.json has `ethPayouts` it
///         runs the upgrade (script/ChimiEthPayouts.sol) as the owner of each locker's ProxyAdmin; after, it checks
///         what was deployed. It uses GIWA's own WETH (the OP Stack predeploy) and the real proxies, so the unwrap
///         into a locker (WETH's 2,300-gas send has to be enough) is tried for real.
///
///         The main check sweeps every live position twice from the same state, once on the code that is live and once
///         on the new code, and compares what each wallet on a lock received: the same amount, in ETH if the wallet is
///         a plain one, exactly as before if it is a contract. It needs the code from before, so it only runs until
///         the upgrade is live.
///
///         GIWA_RPC=https://sepolia-rpc.giwa.io forge test --match-contract ChimiEthPayoutsLiveForkTest
///
///         Run it with the default profile: the lockers were built with it, and the check that the code on GIWA is this
///         source compares the two builds.
///
///         Without GIWA_RPC every test here is skipped.
contract ChimiEthPayoutsLiveForkTest is Test {
    event PaidInEth(address indexed to, uint256 amount);

    struct Dex {
        MonLock locker;
        address router;
        uint24 fee;
    }

    bool internal live;
    /// True when the upgrade is already live (deployments.json has `ethPayouts`).
    bool internal deployed;
    address internal weth;
    ChimiPadV4 internal pad;
    Dex[] internal dexes;

    // Fresh addresses: some of anvil's default accounts carry an EIP-7702 sweeper on GIWA Sepolia.
    address internal creator = makeAddr("ep-creator");
    address internal trader = makeAddr("ep-trader");

    // What one wallet received in a sweep.
    mapping(address => uint256) internal wethBefore;
    mapping(address => uint256) internal ethBefore;
    mapping(address => bool) internal listed;
    /// Paid by a leg this change leaves alone (the coin's rewards or burner, the CHIMI burn), with a share above zero.
    mapping(address => bool) internal otherLeg;
    address[] internal wallets;

    function setUp() public {
        string memory rpc = vm.envOr("GIWA_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        string memory json = vm.readFile("./../web/public/deployments.json");
        assertEq(vm.parseJsonUint(json, ".chainId"), block.chainid);
        weth = vm.parseJsonAddress(json, ".weth");
        pad = ChimiPadV4(payable(vm.parseJsonAddress(json, ".factory")));
        deployed = vm.keyExistsJson(json, ".ethPayouts");
        for (uint256 i; vm.keyExistsJson(json, string.concat(".dexes[", vm.toString(i), "]")); i++) {
            string memory at = string.concat(".dexes[", vm.toString(i), "]");
            dexes.push(
                Dex({
                    locker: MonLock(payable(vm.parseJsonAddress(json, string.concat(at, ".locker")))),
                    router: vm.parseJsonAddress(json, string.concat(at, ".swapRouter")),
                    fee: uint24(vm.parseJsonUint(json, string.concat(at, ".fee")))
                })
            );
        }
        assertGt(dexes.length, 0, "deployments.json lists no DEX");
        vm.deal(creator, 10 ether);
        vm.deal(trader, 100 ether);
        live = true;
    }

    modifier onlyLive() {
        if (!live) vm.skip(true);
        _;
    }

    function _implementation(address proxy) internal view returns (address) {
        bytes32 slot = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
        return address(uint160(uint256(vm.load(proxy, slot))));
    }

    /// @dev Upgrades every locker the way the script does, as the owner of its ProxyAdmin. Nothing to do once live.
    function _upgrade() internal {
        if (deployed) return;
        for (uint256 i; i < dexes.length; i++) {
            address locker = address(dexes[i].locker);
            vm.startPrank(IOwnedEPL(ChimiFeeChoice.proxyAdmin(locker)).owner());
            ChimiEthPayouts.wire(locker, ChimiEthPayouts.deploy(locker));
            vm.stopPrank();
        }
    }

    /// @dev A small buy of every coin with a locked launch position, so every position has ETH-side fees to sweep.
    function _tradeEveryCoin() internal {
        for (uint256 d; d < dexes.length; d++) {
            uint256[] memory ids = dexes[d].locker.allLockedPositions();
            for (uint256 i; i < ids.length; i++) {
                address token = dexes[d].locker.launchTokens(ids[i]);
                if (token == address(0)) continue;
                vm.prank(trader);
                try IRouterEPL(dexes[d].router).exactInputSingle{value: 0.01 ether}(
                    IRouterEPL.ExactInputSingleParams(weth, token, dexes[d].fee, trader, 0.01 ether, 0, 0)
                ) {} catch {}
            }
        }
    }

    function _list(address who) internal {
        if (who == address(0) || listed[who]) return;
        listed[who] = true;
        wallets.push(who);
    }

    /// @dev Every wallet written on a live lock.
    function _listWallets() internal {
        for (uint256 d; d < dexes.length; d++) {
            MonLock locker = dexes[d].locker;
            uint256[] memory ids = locker.allLockedPositions();
            for (uint256 i; i < ids.length; i++) {
                (address beneficiary,,, address backing, uint16 backingBps) = locker.locks(ids[i]);
                (address staker, uint16 stakerBps) = locker.stakerSplits(ids[i]);
                (address cWallet, uint16 cBps) = locker.creatorSplits(ids[i]);
                _list(beneficiary);
                if (cBps > 0) _list(cWallet);
                if (backingBps > 0) {
                    _list(backing);
                    otherLeg[backing] = true;
                }
                if (stakerBps > 0) {
                    _list(staker);
                    otherLeg[staker] = true;
                }
            }
        }
    }

    function _markAll() internal {
        for (uint256 i; i < wallets.length; i++) {
            wethBefore[wallets[i]] = IERC20(weth).balanceOf(wallets[i]);
            ethBefore[wallets[i]] = wallets[i].balance;
        }
    }

    /// @dev The keeper's daily sweep: every position of every locker, 40 at a time. Returns the ETH side swept.
    function _sweepAll() internal returns (uint256 gasUsed) {
        for (uint256 d; d < dexes.length; d++) {
            uint256[] memory ids = dexes[d].locker.allLockedPositions();
            for (uint256 from; from < ids.length; from += 40) {
                uint256 n = ids.length - from < 40 ? ids.length - from : 40;
                uint256[] memory chunk = new uint256[](n);
                for (uint256 i; i < n; i++) {
                    chunk[i] = ids[from + i];
                }
                uint256 g = gasleft();
                dexes[d].locker.collectFeesBatch(chunk);
                gasUsed += g - gasleft();
            }
        }
    }

    // ─── the upgrade ──────────────────────────────────────────────────────────────────────

    function test_live_upgrade_keeps_every_lock_and_setting() public onlyLive {
        if (deployed) vm.skip(true);
        bytes32[] memory before = new bytes32[](dexes.length);
        address[] memory implBefore = new address[](dexes.length);
        for (uint256 i; i < dexes.length; i++) {
            address locker = address(dexes[i].locker);
            before[i] = ChimiEthPayouts.stateHash(locker);
            implBefore[i] = _implementation(locker);
            (bool has,) = locker.staticcall(abi.encodeWithSignature("WETH9()"));
            assertFalse(has, "not upgraded yet");
        }
        _upgrade();
        for (uint256 i; i < dexes.length; i++) {
            address locker = address(dexes[i].locker);
            assertEq(ChimiEthPayouts.stateHash(locker), before[i], "a lock or a setting changed");
            assertTrue(_implementation(locker) != implBefore[i], "upgraded");
            assertEq(dexes[i].locker.WETH9(), weth, "the locker unwraps GIWA's own wrapped ETH");
        }
    }

    function test_live_lockers_pay_in_eth() public onlyLive {
        _upgrade();
        for (uint256 i; i < dexes.length; i++) {
            assertEq(dexes[i].locker.WETH9(), weth);
            assertEq(address(dexes[i].locker).balance, 0, "no ETH sits in a locker");
        }
    }

    /// @dev The code on GIWA is this source: each locker's implementation equals a fresh build on its own position
    ///      manager, up to the compiler's trailing metadata (which records file paths).
    function test_live_deployed_code_is_this_build() public onlyLive {
        if (!deployed) vm.skip(true);
        for (uint256 i; i < dexes.length; i++) {
            address built = address(new MonLockProxyInit(address(dexes[i].locker.POSITION_MANAGER())));
            assertEq(
                keccak256(_withoutMetadata(built.code)),
                keccak256(_withoutMetadata(_implementation(address(dexes[i].locker)).code)),
                "locker implementation"
            );
        }
    }

    /// @dev Drops solc's CBOR metadata: its length is in the code's last two bytes.
    function _withoutMetadata(bytes memory code) internal pure returns (bytes memory out) {
        uint256 tail = (uint256(uint8(code[code.length - 2])) << 8) + uint8(code[code.length - 1]) + 2;
        out = new bytes(code.length - tail);
        for (uint256 i; i < out.length; i++) {
            out[i] = code[i];
        }
    }

    // ─── what each wallet gets ────────────────────────────────────────────────────────────

    function test_live_every_wallet_gets_the_same_amount_and_plain_wallets_get_it_in_eth() public onlyLive {
        if (deployed) vm.skip(true);
        _tradeEveryCoin();
        _listWallets();
        assertGt(wallets.length, 2, "wallets on the live locks");

        // On the code that is live. What it paid is kept in memory: going back to the start undoes storage too.
        uint256[] memory oldWeth = new uint256[](wallets.length);
        uint256[] memory oldEth = new uint256[](wallets.length);
        uint256 start = vm.snapshotState();
        _markAll();
        _sweepAll();
        uint256 paid;
        for (uint256 i; i < wallets.length; i++) {
            oldWeth[i] = IERC20(weth).balanceOf(wallets[i]) - wethBefore[wallets[i]];
            oldEth[i] = wallets[i].balance - ethBefore[wallets[i]];
            paid += oldWeth[i] + oldEth[i];
        }
        assertGt(paid, 0, "the sweep paid something");
        vm.revertToState(start);

        // The same sweep from the same state, on the new code.
        _upgrade();
        uint256[] memory lockerWeth = new uint256[](dexes.length);
        for (uint256 d; d < dexes.length; d++) {
            lockerWeth[d] = IERC20(weth).balanceOf(address(dexes[d].locker));
        }
        _markAll();
        _sweepAll();

        uint256 plain;
        uint256 contracts;
        uint256 inEth;
        for (uint256 i; i < wallets.length; i++) {
            address who = wallets[i];
            uint256 newWeth = IERC20(weth).balanceOf(who) - wethBefore[who];
            uint256 newEth = who.balance - ethBefore[who];
            assertEq(newWeth + newEth, oldWeth[i] + oldEth[i], "the same amount as before");
            if (who.code.length > 0) {
                contracts++;
                assertEq(newWeth, oldWeth[i], "a contract gets wrapped ETH exactly as before");
                assertEq(newEth, oldEth[i], "and ETH exactly as before");
            } else if (!otherLeg[who]) {
                plain++;
                assertEq(newWeth, 0, "a plain wallet gets none of it wrapped");
                assertEq(oldEth[i], 0, "it used to get all of it wrapped");
                inEth += newEth;
            }
        }
        emit log_named_uint("wallets on the live locks", wallets.length);
        emit log_named_uint("  plain wallets, now paid in ETH", plain);
        emit log_named_uint("  contracts, paid exactly as before", contracts);
        emit log_named_uint("  ETH paid to plain wallets (wei)", inEth);
        emit log_named_uint("  everything the sweep paid (wei)", paid);
        assertGt(plain, 0, "plain wallets on the live locks");
        assertGt(inEth, 0, "ETH reached them");
        for (uint256 d; d < dexes.length; d++) {
            assertEq(IERC20(weth).balanceOf(address(dexes[d].locker)), lockerWeth[d], "the locker kept no wrapped ETH");
            assertEq(address(dexes[d].locker).balance, 0, "and no ETH");
        }
    }

    function test_live_a_second_sweep_pays_nothing() public onlyLive {
        _upgrade();
        _tradeEveryCoin();
        _listWallets();
        _sweepAll();
        _markAll();
        _sweepAll();
        for (uint256 i; i < wallets.length; i++) {
            assertEq(IERC20(weth).balanceOf(wallets[i]), wethBefore[wallets[i]]);
            assertEq(wallets[i].balance, ethBefore[wallets[i]]);
        }
    }

    /// @dev A launch through the live pad after the upgrade: the creator's share of a real trade arrives as ETH.
    function test_live_a_new_coins_creator_is_paid_in_eth() public onlyLive {
        _upgrade();
        Dex memory dex = dexes[dexes.length - 1];
        assertEq(pad.lpLocker(), address(dex.locker), "new coins lock on the last DEX's locker");
        vm.prank(creator);
        address token = pad.launch{value: 0}("Paid In ETH", "PETH", false, false);
        uint256 id = pad.getPool(token).positionId;
        (address beneficiary,,,,) = dex.locker.locks(id);
        (address wallet, uint16 creatorBps) = dex.locker.creatorSplits(id);
        assertEq(wallet, creator);

        vm.prank(trader);
        IRouterEPL(dex.router).exactInputSingle{value: 1 ether}(
            IRouterEPL.ExactInputSingleParams(weth, token, dex.fee, trader, 1 ether, 0, 0)
        );
        uint256 ethBeforeSweep = creator.balance;
        uint256 platformBefore = IERC20(weth).balanceOf(beneficiary) + beneficiary.balance;
        vm.expectEmit(true, false, false, false, address(dex.locker));
        emit PaidInEth(creator, 0);
        (uint256 a0, uint256 a1) = dex.locker.collectFees(id);
        uint256 wethFee = token < weth ? a1 : a0;
        assertApproxEqAbs(wethFee, (1 ether * uint256(dex.fee)) / 1e6, 10, "the pool's fee on the buy");
        assertEq(creator.balance - ethBeforeSweep, (wethFee * creatorBps) / 10_000, "the creator's share, as ETH");
        assertEq(IERC20(weth).balanceOf(creator), 0, "none of it wrapped");
        assertGt(IERC20(weth).balanceOf(beneficiary) + beneficiary.balance - platformBefore, 0, "the platform's share");
    }

    /// @dev What the keeper's daily sweep costs on the new code, for the record.
    function test_live_the_daily_sweep_goes_through() public onlyLive {
        _upgrade();
        _tradeEveryCoin();
        uint256 gasUsed = _sweepAll();
        emit log_named_uint("gas for a sweep of every live position", gasUsed);
        assertLt(gasUsed, 30_000_000);
    }
}
