// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {GrantVault} from "../src/GrantVault.sol";

/// @dev An independent ledger records inputs, and knows nothing about vault storage or its vesting helper.
contract GrantHandler is Test {
    struct Deposit {
        uint256 timestamp;
        uint256 amount;
    }

    uint64 public constant TERM = 30 days;
    uint64 public immutable start;
    GrantVault public immutable original;
    GrantVault public immutable fresh;
    Deposit[] private ledger;
    uint256 public funded;

    constructor() {
        start = uint64(block.timestamp + 1 days);
        original = new GrantVault(payable(makeAddr("original recipient")), start, TERM, GrantVault.Clock.Original);
        fresh = new GrantVault(payable(makeAddr("fresh recipient")), start, TERM, GrantVault.Clock.PerDeposit);
    }

    function deposit(uint96 rawAmount) external {
        if (ledger.length == fresh.MAX_TRANCHES()) return;
        uint256 amount = uint256(rawAmount) + 1;
        vm.deal(address(this), amount * 2);
        original.fund{value: amount}();
        fresh.fund{value: amount}();
        ledger.push(Deposit(block.timestamp, amount));
        funded += amount;
    }

    function advance(uint32 secondsToWait) external {
        vm.warp(block.timestamp + bound(secondsToWait, 0, 7 days));
    }

    function collect(bool perDeposit) external {
        GrantVault vault = perDeposit ? fresh : original;
        if (vault.releasable() > 0) vault.release();
    }

    function modelVested() external view returns (uint256 pooled, uint256 individual) {
        pooled = funded * elapsedSince(start) / TERM;
        for (uint256 i; i < ledger.length; ++i) {
            Deposit memory entry = ledger[i];
            uint256 begins = entry.timestamp > start ? entry.timestamp : start;
            individual += entry.amount * elapsedSince(begins) / TERM;
        }
    }

    function elapsedSince(uint256 begins) private view returns (uint256) {
        if (block.timestamp <= begins) return 0;
        uint256 delta = block.timestamp - begins;
        return delta < TERM ? delta : TERM;
    }
}

contract GrantVaultInvariantTest is Test {
    GrantHandler private handler;
    GrantVault private original;
    GrantVault private fresh;

    function setUp() public {
        handler = new GrantHandler();
        original = handler.original();
        fresh = handler.fresh();
        bytes4[] memory calls = new bytes4[](3);
        calls[0] = handler.deposit.selector;
        calls[1] = handler.advance.selector;
        calls[2] = handler.collect.selector;
        targetSelector(FuzzSelector(address(handler), calls));
        targetContract(address(handler));
    }

    function invariant_FundingMatchesIndependentLedger() public view {
        assertEq(original.totalFunded(), handler.funded());
        assertEq(fresh.totalFunded(), handler.funded());
    }

    function invariant_RecordedDepositsAreConserved() public view {
        assertEq(address(original).balance + original.released(), handler.funded());
        assertEq(address(fresh).balance + fresh.released(), handler.funded());
    }

    function invariant_RecipientReceivedEveryReleasedWei() public view {
        assertEq(original.beneficiary().balance, original.released());
        assertEq(fresh.beneficiary().balance, fresh.released());
    }

    function invariant_AvailableMatchesIndependentSchedule() public view {
        (uint256 pooled, uint256 individual) = handler.modelVested();
        assertEq(original.releasable() + original.released(), pooled);
        assertEq(fresh.releasable() + fresh.released(), individual);
    }

    function invariant_OriginalClockNeverVestsLess() public view {
        assertGe(original.vestedAt(block.timestamp), fresh.vestedAt(block.timestamp));
    }
}
