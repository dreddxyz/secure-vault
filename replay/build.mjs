import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (file) => readFileSync(resolve(root, file), 'utf8').replaceAll('\r\n', '\n');
const hash = (text) => createHash('sha256').update(text).digest('hex');
const actions = ['fund', 'collect', 'observe'];

function toWei(value, unit) {
  assert.equal(typeof value, 'string', 'Use a quoted decimal for deposit amounts');
  assert.match(value, /^(0|[1-9]\d*)(\.\d{1,18})?$/, 'Invalid deposit amount');
  const [whole, fraction = ''] = value.split('.');
  assert(unit === 'ETH' || !fraction, 'Wei amounts must be integers');
  const wei = unit === 'wei' ? BigInt(whole) : BigInt(whole + fraction.padEnd(18, '0'));
  assert(wei > 0n && wei < 2n ** 128n, 'Deposit must fit a positive uint128');
  return wei;
}

function record(scenario) {
  const { id, title, description, unit, steps, focus, termDays } = scenario;
  assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert(typeof title === 'string' && title.length && typeof description === 'string');
  assert(['ETH', 'wei'].includes(unit));
  assert(Number.isInteger(termDays) && termDays > 0 && termDays <= 0xffffffff);
  assert(Array.isArray(steps) && Number.isInteger(focus) && focus >= 0 && focus < steps.length);
  assert(steps.filter((s) => s.action === 'fund').length <= 32, 'Fresh-clock deposit limit is 32');
  const amounts = steps.map(({ day, action, amount }, index) => {
    assert(Number.isInteger(day) && day >= 0 && day <= 0xffffffff, 'Invalid day');
    assert(index === 0 || day >= steps[index - 1].day, 'Days must be ordered');
    assert(actions.includes(action) && (action === 'fund') === (amount !== undefined), 'Invalid action or amount');
    return action === 'fund' ? toWei(amount, unit) : 0n;
  });

  const result = spawnSync(process.env.FORGE_BIN || 'forge', [
    'script', 'script/Replay.s.sol:Replay', '--json', '--sig', 'run(uint32,uint32[],uint8[],uint128[])',
    String(termDays), JSON.stringify(steps.map((s) => s.day)), JSON.stringify(steps.map((s) => actions.indexOf(s.action))),
    '[' + amounts.join(',') + ']',
  ], { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Forge failed for ' + id + '\n' + result.stderr + '\n' + result.stdout.slice(0, 1800));
  const run = JSON.parse(result.stdout);
  assert.equal(run.success, true, 'EVM rehearsal failed');
  const hex = run.returns.receipts.value;
  assert.match(hex, /^0x[0-9a-f]+$/i);
  const rows = JSON.parse(Buffer.from(hex.slice(2), 'hex').toString('utf8'));
  assert.equal(rows.length, steps.length);
  let deposited = 0n;
  const events = steps.map((step, i) => {
    deposited += amounts[i];
    for (const state of [rows[i].original, rows[i].fresh]) {
      assert.equal(BigInt(state.funded), deposited, 'Sponsor ledger mismatch');
      assert.equal(BigInt(state.held) + BigInt(state.paid), deposited, 'Cash balance mismatch');
      assert.equal(BigInt(state.due) + BigInt(state.paid), BigInt(state.vested), 'Entitlement mismatch');
      assert.equal(state.received, state.paid, 'Beneficiary receipt mismatch');
    }
    return { ...step, ...(step.action === 'fund' ? { amountWei: amounts[i].toString() } : {}), ...rows[i] };
  });
  const trace = { id, title, description, unit, termDays, focus, events };
  return { ...trace, sha256: hash(JSON.stringify(trace)) };
}

const scenarios = JSON.parse(read('replay/cases.json'));
assert(scenarios.length > 0 && new Set(scenarios.map((s) => s.id)).size === scenarios.length, 'Case IDs must be unique');
const evidence = {
  format: 'vault-replay/1',
  contractSha256: hash(read('src/GrantVault.sol')),
  cases: scenarios.map(record),
};
const page = read('replay/view.html')
  .replace('/* INLINE_STYLE */', () => read('replay/style.css'))
  .replace('/* INLINE_VIEWER */', () => read('replay/export-test.mjs') + '\n' + read('replay/viewer.js'))
  .replace('COUNTER_RECORDING', () => JSON.stringify(JSON.parse(read('replay/counter-recording.json'))).replaceAll('<', '\\u003c'))
  .replace('EVIDENCE_JSON', () => JSON.stringify(evidence).replaceAll('<', '\\u003c'));
if (process.argv.includes('--check')) {
  assert.equal(hash(read('index.html')), hash(page), 'Replay is stale. Run node replay/build.mjs');
} else {
  const tmp = resolve(root, '.replay-' + randomUUID() + '.tmp');
  writeFileSync(tmp, page);
  renameSync(tmp, resolve(root, 'index.html'));
}
for (const c of evidence.cases) console.log(c.id, c.events.length + ' steps', c.sha256);
