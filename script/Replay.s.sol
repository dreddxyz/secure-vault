// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Script} from "forge-std/Script.sol";
import {GrantVault} from "../src/GrantVault.sol";

/// @notice Record the results of calling two fresh grant contracts on Forge's local EVM.
contract Replay is Script {
    uint64 private constant EPOCH = 1_900_000_000;
    address private constant SPONSOR = address(0x5150);
    enum Action {
        Fund,
        Collect,
        Observe
    }

    function run(uint32 termDays, uint32[] calldata daysAt, Action[] calldata actions, uint128[] calldata amounts)
        external
        returns (bytes memory receipts)
    {
        require(termDays > 0 && daysAt.length > 0 && daysAt.length == actions.length && daysAt.length == amounts.length);
        vm.warp(EPOCH);
        address payable firstRecipient = payable(address(0xA11CE));
        address payable secondRecipient = payable(address(0xB0B));
        vm.deal(firstRecipient, 0);
        vm.deal(secondRecipient, 0);
        uint64 term = uint64(termDays) * 1 days;
        vm.startPrank(SPONSOR);
        GrantVault original = new GrantVault(firstRecipient, EPOCH, term, GrantVault.Clock.Original);
        GrantVault fresh = new GrantVault(secondRecipient, EPOCH, term, GrantVault.Clock.PerDeposit);

        string memory rows = "[";
        for (uint256 i; i < daysAt.length; ++i) {
            require(i == 0 || daysAt[i] >= daysAt[i - 1], "Days must be ordered");
            require((actions[i] == Action.Fund) == (amounts[i] > 0), "Only fund takes an amount");
            vm.warp(EPOCH + uint256(daysAt[i]) * 1 days);
            vm.deal(SPONSOR, uint256(amounts[i]) * 2);
            string memory left = _record(original, actions[i], amounts[i]);
            string memory right = _record(fresh, actions[i], amounts[i]);
            rows = string.concat(rows, i == 0 ? "" : ",", '{"original":', left, ',"fresh":', right, "}");
        }
        vm.stopPrank();
        return bytes(string.concat(rows, "]"));
    }

    function _record(GrantVault vault, Action action, uint256 amount) private returns (string memory) {
        uint256 vestedBefore = vault.vestedAt(vm.getBlockTimestamp());
        string memory outcome = "observed";
        if (action == Action.Fund) {
            vault.fund{value: amount}();
            outcome = "funded";
        } else if (action == Action.Collect) {
            try vault.release() returns (uint256 paid) {
                require(paid > 0);
                outcome = "paid";
            } catch (bytes memory reason) {
                require(
                    keccak256(reason) == keccak256(abi.encodeWithSelector(GrantVault.NothingDue.selector)),
                    "Unexpected release failure"
                );
                outcome = "nothing due";
            }
        }
        // Decimal strings keep every wei exact in JSON readers, including browsers.
        vm.serializeString("state", "outcome", outcome);
        vm.serializeString("state", "vestedBefore", vm.toString(vestedBefore));
        vm.serializeString("state", "funded", vm.toString(vault.totalFunded()));
        vm.serializeString("state", "vested", vm.toString(vault.vestedAt(vm.getBlockTimestamp())));
        vm.serializeString("state", "due", vm.toString(vault.releasable()));
        vm.serializeString("state", "paid", vm.toString(vault.released()));
        vm.serializeString("state", "held", vm.toString(address(vault).balance));
        return vm.serializeString("state", "received", vm.toString(vault.beneficiary().balance));
    }
}
