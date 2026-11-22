// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {GrantVault} from "../src/GrantVault.sol";

contract GrantRecipient {
    bool public accepts;

    function enablePayments() external {
        accepts = true;
    }

    receive() external payable {
        require(accepts);
    }
}

contract GrantVaultTest is Test {
    uint64 private constant START = 1_900_000_000;
    uint64 private constant TERM = 100 days;
    address payable private recipient;
    GrantVault private original;
    GrantVault private fresh;

    function setUp() public {
        vm.warp(START);
        recipient = payable(makeAddr("recipient"));
        original = new GrantVault(recipient, START, TERM, GrantVault.Clock.Original);
        fresh = new GrantVault(recipient, START, TERM, GrantVault.Clock.PerDeposit);
        vm.deal(address(this), 1_000 ether);
    }

    function fundBoth(uint256 amount) private {
        original.fund{value: amount}();
        fresh.fund{value: amount}();
    }

    function test_MidpointTopUpCreatesThirtyEtherGap() public {
        fundBoth(100 ether);
        vm.warp(START + TERM / 2);
        assertEq(original.release(), 50 ether);
        assertEq(fresh.release(), 50 ether);
        fundBoth(60 ether);
        assertEq(original.releasable(), 30 ether);
        assertEq(fresh.releasable(), 0);
        vm.warp(START + TERM);
        assertEq(original.releasable(), 110 ether);
        assertEq(fresh.releasable(), 80 ether);
        vm.warp(START + TERM + TERM / 2);
        assertEq(fresh.releasable(), 110 ether);
    }

    function test_DepositAfterEndStartsOnlyTheFreshClock() public {
        vm.warp(START + TERM + 1);
        fundBoth(9 ether);
        assertEq(original.release(), 9 ether);
        vm.expectRevert(GrantVault.NothingDue.selector);
        fresh.release();
        vm.warp(START + 2 * TERM + 1);
        assertEq(fresh.release(), 9 ether);
    }

    function test_PreStartDepositsWaitForTheAgreedStart() public {
        vm.warp(START - 7 days);
        fundBoth(8 ether);
        assertEq(original.releasable(), 0);
        assertEq(fresh.releasable(), 0);
        assertEq(fresh.vestedAt(START), 0);
        assertEq(fresh.vestedAt(START + TERM / 2), 4 ether);
        assertEq(original.vestedAt(START + TERM / 2), 4 ether);
    }

    function test_IndependentRoundingReleasesLastWeiAtMaturity() public {
        fundBoth(1);
        fundBoth(1);
        vm.warp(START + TERM / 2);
        assertEq(original.release(), 1);
        assertEq(fresh.releasable(), 0);
        vm.warp(START + TERM);
        assertEq(original.release(), 1);
        assertEq(fresh.release(), 2);
    }

    function test_ReleasePaysOnlyTheBeneficiaryAndCannotPayTwice() public {
        fundBoth(8 ether);
        vm.warp(START + TERM / 4);
        address caller = makeAddr("third-party caller");
        vm.expectEmit(true, false, false, true, address(fresh));
        emit GrantVault.Released(recipient, 2 ether);
        vm.prank(caller);
        fresh.release();
        assertEq(recipient.balance, 2 ether);
        assertEq(caller.balance, 0);
        vm.expectRevert(GrantVault.NothingDue.selector);
        fresh.release();
        assertEq(fresh.released(), 2 ether);
    }

    function test_RejectedPaymentCanBeRetriedInFull() public {
        GrantRecipient payee = new GrantRecipient();
        GrantVault grant = new GrantVault(payable(address(payee)), START, TERM, GrantVault.Clock.Original);
        grant.fund{value: 5 ether}();
        vm.warp(START + TERM);
        vm.expectRevert(GrantVault.PaymentFailed.selector);
        grant.release();
        assertEq(grant.released(), 0);
        assertEq(address(grant).balance, 5 ether);
        payee.enablePayments();
        assertEq(grant.release(), 5 ether);
        assertEq(address(payee).balance, 5 ether);
    }

    function test_OnlySponsorMayFund() public {
        address other = makeAddr("other");
        vm.deal(other, 1 ether);
        vm.expectRevert(GrantVault.OnlySponsor.selector);
        vm.prank(other);
        fresh.fund{value: 1 ether}();
        assertEq(fresh.totalFunded(), 0);
    }

    function test_InvalidInputs() public {
        vm.expectRevert(GrantVault.InvalidGrant.selector);
        new GrantVault(payable(address(0)), START, TERM, GrantVault.Clock.Original);
        vm.expectRevert(GrantVault.InvalidGrant.selector);
        new GrantVault(recipient, START, 0, GrantVault.Clock.PerDeposit);
        vm.expectRevert(GrantVault.EmptyDeposit.selector);
        original.fund();
    }

    function test_FreshTrancheCapKeepsAllExistingClaimsPayable() public {
        uint256 limit = fresh.MAX_TRANCHES();
        for (uint256 i; i < limit; ++i) {
            fundBoth(1);
        }
        vm.expectRevert(GrantVault.TooManyDeposits.selector);
        fresh.fund{value: 1}();
        original.fund{value: 1}();
        vm.warp(START + TERM);
        assertEq(fresh.release(), limit);
        assertEq(original.release(), limit + 1);
    }

    function test_UntrackedEtherDoesNotEnlargeGrant() public {
        original.fund{value: 2 ether}();
        vm.deal(address(original), 3 ether);
        vm.warp(START + TERM);
        assertEq(original.release(), 2 ether);
        assertEq(address(original).balance, 1 ether);
    }

    function test_LargeAllocationUsesFullPrecision() public {
        GrantVault grant = new GrantVault(recipient, START, 4, GrantVault.Clock.Original);
        uint256 amount = type(uint256).max - 2;
        vm.deal(address(this), amount);
        grant.fund{value: amount}();
        assertEq(grant.vestedAt(START + 3), (amount / 4) * 3 + ((amount % 4) * 3) / 4);
        assertEq(grant.vestedAt(START + 4), amount);
    }

    function testFuzz_OneTopUpMatchesBothFormulas(uint96 first, uint96 extra, uint32 rawTime) public {
        vm.assume(first > 0 && extra > 0);
        vm.deal(address(this), 2 * (uint256(first) + extra));
        fundBoth(first);
        uint256 elapsed = bound(rawTime, 0, TERM);
        vm.warp(START + elapsed);
        fundBoth(extra);
        assertEq(original.releasable(), (uint256(first) + extra) * elapsed / TERM);
        assertEq(fresh.releasable(), uint256(first) * elapsed / TERM);
        vm.warp(START + elapsed + TERM);
        assertEq(original.release(), uint256(first) + extra);
        assertEq(fresh.release(), uint256(first) + extra);
    }
}
