// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ProxyAdmin} from "@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol";
import {ITransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import {ChimiCoinCode} from "../src/ChimiCoinV2.sol";
import {ChimiPadV5} from "../src/ChimiPadV5.sol";
import {InstantErc20QuoteFactoryProxyInit} from "../src/InstantErc20QuoteFactoryProxyInit.sol";
import {ChimiFeeChoice} from "./ChimiFeeChoice.sol";

/// @notice The holders' share a creator picks, and anti-snipe, on a pad that already has rewards to holders
///         (ChimiPadV4): `deploy` creates the ChimiCoinCode and ChimiPadV5 (the same quote, WETH, burner, creator lock
///         and holder rewards as the live implementation); `wire` upgrades the pad. Coins already launched are
///         untouched, and V3's and V4's launch functions keep working.
///         Not a Script, so forge tests can call it.
library ChimiLaunchOptionsUpgrade {
    struct Addresses {
        address coinCode;
        address padImpl;
    }

    /// @param burner the ChimiBurner the live pad uses (BURNER()).
    /// @param creatorLock the ChimiCreatorLock the live pad uses (CREATOR_LOCK()).
    /// @param holderRewards the ChimiHolderRewards the live pad uses (HOLDER_REWARDS()).
    function deploy(address pad, address burner, address creatorLock, address holderRewards)
        internal
        returns (Addresses memory a)
    {
        InstantErc20QuoteFactoryProxyInit p = InstantErc20QuoteFactoryProxyInit(payable(pad));
        a.coinCode = address(new ChimiCoinCode());
        // Same quote, decimals and WETH as the live implementation; those are in its code, not in the proxy.
        a.padImpl = address(
            new ChimiPadV5(address(p.QUOTE()), p.quoteDecimals(), address(p.WETH()), burner, creatorLock, holderRewards, a.coinCode)
        );
    }

    function wire(Addresses memory a, address pad) internal {
        ProxyAdmin(ChimiFeeChoice.proxyAdmin(pad)).upgradeAndCall(ITransparentUpgradeableProxy(pad), a.padImpl, "");
    }
}
