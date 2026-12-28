// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev The locker pays a creator's and the platform's share of wrapped ETH to a plain wallet as ETH. A test marks a
///      wallet just before a sweep and reads what the sweep paid it.
abstract contract EthPaid {
    mapping(address => uint256) private _ethBefore;

    function _mark(address who) internal {
        _ethBefore[who] = who.balance;
    }

    function _mark(address a, address b) internal {
        _mark(a);
        _mark(b);
    }

    function _ethPaid(address who) internal view returns (uint256) {
        return who.balance - _ethBefore[who];
    }
}
