// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

/// @notice A single-beneficiary ETH grant with an immutable policy for future deposits.
contract GrantVault {
    enum Clock {
        Original,
        PerDeposit
    }

    struct Tranche {
        uint256 startsAt;
        uint256 amount;
    }

    error InvalidGrant();
    error OnlySponsor();
    error EmptyDeposit();
    error TooManyDeposits();
    error NothingDue();
    error PaymentFailed();

    event Funded(uint256 amount, uint256 startsAt);
    event Released(address indexed beneficiary, uint256 amount);

    uint256 public constant MAX_TRANCHES = 32;
    address public immutable sponsor;
    address payable public immutable beneficiary;
    Clock public immutable clock;
    uint64 public immutable start;
    uint64 public immutable duration;

    uint256 public totalFunded;
    uint256 public released;
    Tranche[] private tranches;

    constructor(address payable recipient, uint64 startTime, uint64 vestingDuration, Clock topUpClock) {
        if (recipient == address(0) || recipient == address(this) || vestingDuration == 0) revert InvalidGrant();
        sponsor = msg.sender;
        beneficiary = recipient;
        start = startTime;
        duration = vestingDuration;
        clock = topUpClock;
    }

    /// @notice Fund the grant. Every per-deposit installment rounds independently to whole wei.
    function fund() external payable {
        if (msg.sender != sponsor) revert OnlySponsor();
        if (msg.value == 0) revert EmptyDeposit();
        uint256 startsAt = start;
        if (clock == Clock.PerDeposit) {
            if (tranches.length == MAX_TRANCHES) revert TooManyDeposits();
            if (block.timestamp > startsAt) startsAt = block.timestamp;
            tranches.push(Tranche(startsAt, msg.value));
        }
        totalFunded += msg.value;
        emit Funded(msg.value, startsAt);
    }

    /// @notice Evaluate the deposits recorded so far at a given timestamp.
    function vestedAt(uint256 timestamp) public view returns (uint256 vested) {
        if (clock == Clock.Original) return _linear(totalFunded, start, timestamp);
        for (uint256 i; i < tranches.length; ++i) {
            Tranche storage tranche = tranches[i];
            vested += _linear(tranche.amount, tranche.startsAt, timestamp);
        }
    }

    function releasable() public view returns (uint256) {
        return vestedAt(block.timestamp) - released;
    }

    /// @notice Anyone may trigger payment. All proceeds go to the fixed beneficiary.
    function release() external returns (uint256 amount) {
        amount = releasable();
        if (amount == 0) revert NothingDue();
        released += amount;
        emit Released(beneficiary, amount);
        (bool paid,) = beneficiary.call{value: amount}("");
        if (!paid) revert PaymentFailed();
    }

    function _linear(uint256 amount, uint256 startsAt, uint256 timestamp) private view returns (uint256) {
        if (timestamp <= startsAt) return 0;
        uint256 elapsed = timestamp - startsAt;
        if (elapsed >= duration) return amount;
        // Split the product to preserve floor division even for a near-uint256 allocation.
        // The remainder and elapsed are both smaller than the uint64 duration.
        return (amount / duration) * elapsed + (amount % duration) * elapsed / duration;
    }
}
