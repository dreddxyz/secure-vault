// Turn an observed prefix into a portable, exact-value regression test in this repository.
export function checkpointTest(scenario, index) {
  const prefix = scenario.events.slice(0, index + 1);
  const literal = (wei) => {
    const n = BigInt(wei);
    return n !== 0n && n % 10n ** 18n === 0n ? n / 10n ** 18n + ' ether' : n.toString();
  };
  const steps = [];
  for (const [i, event] of prefix.entries()) {
    steps.push('', '        // Step ' + (i + 1) + ': ' + event.action + ', day ' + event.day + '.',
      '        vm.warp(uint256(START) + ' + event.day + ' days);');
    for (const key of ['original', 'fresh']) {
      const row = event[key];
      if (event.action === 'fund') {
        steps.push('        ' + key + '.fund{value: ' + literal(event.amountWei) + '}();');
      } else if (event.action === 'collect') {
        if (row.outcome === 'nothing due') steps.push('        vm.expectRevert(GrantVault.NothingDue.selector);');
        steps.push('        ' + key + '.release();');
      }
      const expected = ['funded', 'vested', 'paid', 'due', 'held'].map((field) => literal(row[field])).join(', ');
      steps.push('        check(' + key + ', ' + expected + ');');
    }
  }
  return [
    '// SPDX-License-Identifier: UNLICENSED', 'pragma solidity 0.8.30;', '',
    'import {Test} from "forge-std/Test.sol";', 'import {GrantVault} from "src/GrantVault.sol";', '',
    '// Vault Replay case ' + scenario.id + ' / step ' + (index + 1) + '.',
    '// Recording SHA-256: ' + scenario.sha256,
    'contract ReplayCheckpointTest is Test {', '    uint64 private constant START = 1_900_000_000;', '',
    '    function test_RecordedCheckpoint() public {', '        vm.warp(START);',
    '        uint64 term = ' + scenario.termDays + ' days;',
    '        GrantVault original = new GrantVault(payable(address(0xA11CE)), START, term, GrantVault.Clock.Original);',
    '        GrantVault fresh = new GrantVault(payable(address(0xB0B)), START, term, GrantVault.Clock.PerDeposit);',
    '        vm.deal(address(this), ' + literal(BigInt(prefix.at(-1).original.funded) * 2n) + ');',
    ...steps, '    }', '',
    '    function check(GrantVault vault, uint256 funded, uint256 vested, uint256 paid, uint256 due, uint256 held) private view {',
    '        assertEq(vault.totalFunded(), funded);', '        assertEq(vault.vestedAt(block.timestamp), vested);',
    '        assertEq(vault.released(), paid);', '        assertEq(vault.beneficiary().balance, paid);',
    '        assertEq(vault.releasable(), due);', '        assertEq(address(vault).balance, held);',
    '    }', '}', '',
  ].join('\n');
}
