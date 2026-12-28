// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ProxyAdmin} from "@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol";
import {ITransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import {MonLock} from "../src/MonLock.sol";
import {MonLockProxyInit} from "../src/MonLockProxyInit.sol";
import {ChimiFeeChoice} from "./ChimiFeeChoice.sol";

/// @notice Fees paid in ETH: a locker upgraded in place so that a creator's and the platform's share of wrapped ETH
///         reaches a plain wallet as ETH (MonLock._payOut). `deploy` builds the new implementation on the locker's own
///         position manager; `wire` upgrades the locker. The new code adds no storage, so every lock keeps its term,
///         wallets and shares. Not a Script, so forge tests can call it.
library ChimiEthPayouts {
    /// @dev Everything a lock is made of, hashed. The same before and after an upgrade.
    function lockHash(address locker, uint256 id) internal view returns (bytes32) {
        MonLock l = MonLock(payable(locker));
        (address beneficiary, uint64 unlockTime, bool withdrawn, address backingWallet, uint16 backingBps) = l.locks(id);
        (address stakerWallet, uint16 stakerBps) = l.stakerSplits(id);
        (address creatorWallet, uint16 creatorBps) = l.creatorSplits(id);
        return keccak256(
            abi.encode(
                beneficiary,
                unlockTime,
                withdrawn,
                backingWallet,
                backingBps,
                stakerWallet,
                stakerBps,
                creatorWallet,
                creatorBps,
                l.launchTokens(id),
                l.quoteTokens(id),
                l.memeMode(id),
                l.dexSeedPending(id)
            )
        );
    }

    /// @dev The locker's settings and every lock it holds, hashed.
    function stateHash(address locker) internal view returns (bytes32 h) {
        MonLock l = MonLock(payable(locker));
        uint256[] memory ids = l.allLockedPositions();
        h = keccak256(
            abi.encode(
                l.owner(),
                l.defaultBeneficiary(),
                l.defaultLockDuration(),
                l.stamper(),
                l.factory(),
                address(l.POSITION_MANAGER()),
                ids
            )
        );
        for (uint256 i; i < ids.length; i++) {
            h = keccak256(abi.encode(h, lockHash(locker, ids[i])));
        }
    }

    function deploy(address locker) internal returns (address impl) {
        impl = address(new MonLockProxyInit(address(MonLock(payable(locker)).POSITION_MANAGER())));
    }

    function wire(address locker, address impl) internal {
        ProxyAdmin(ChimiFeeChoice.proxyAdmin(locker)).upgradeAndCall(ITransparentUpgradeableProxy(locker), impl, "");
    }
}
