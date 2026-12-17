// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ProxyAdmin} from "@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol";
import {ITransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import {ChimiHolderRewards} from "../src/ChimiHolderRewards.sol";
import {ChimiPadV4} from "../src/ChimiPadV4.sol";
import {InstantErc20QuoteFactoryProxyInit} from "../src/InstantErc20QuoteFactoryProxyInit.sol";
import {ChimiFeeChoice} from "./ChimiFeeChoice.sol";

/// @notice Rewards to holders, on a pad that already has the fee choice and the creator lock (ChimiPadV3): `deploy`
///         creates the ChimiHolderRewards (fixed to the pad's proxy) and ChimiPadV4 (the same quote, WETH, burner and
///         creator lock as the live implementation, plus the holder rewards); `wire` upgrades the pad. Coins already
///         launched are untouched: only launches made with `launch`/`launchLocked` and holderRewards get it.
///         Not a Script, so forge tests can call it.
library ChimiHolderRewardsUpgrade {
    struct Addresses {
        address holderRewards;
        address padImpl;
    }

    /// @param burner the ChimiBurner the live pad uses (ChimiPadV3.BURNER()).
    /// @param creatorLock the ChimiCreatorLock the live pad uses (ChimiPadV3.CREATOR_LOCK()).
    function deploy(address pad, address burner, address creatorLock) internal returns (Addresses memory a) {
        InstantErc20QuoteFactoryProxyInit p = InstantErc20QuoteFactoryProxyInit(payable(pad));
        address weth = address(p.WETH());
        a.holderRewards = address(new ChimiHolderRewards(weth, pad));
        // Same quote, decimals and WETH as the live implementation; those are in its code, not in the proxy.
        a.padImpl = address(new ChimiPadV4(address(p.QUOTE()), p.quoteDecimals(), weth, burner, creatorLock, a.holderRewards));
    }

    function wire(Addresses memory a, address pad) internal {
        ProxyAdmin(ChimiFeeChoice.proxyAdmin(pad)).upgradeAndCall(ITransparentUpgradeableProxy(pad), a.padImpl, "");
    }
}
