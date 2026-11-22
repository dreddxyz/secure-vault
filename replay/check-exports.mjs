import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { checkpointTest } from './export-test.mjs';

const root = resolve(import.meta.dirname, '..');
const page = readFileSync(join(root, 'index.html'), 'utf8');
const evidence = JSON.parse(page.match(/<script id="evidence" type="application\/json">([^<]+)<\/script>/)[1]);
const dir = mkdtempSync(join(root, '.checkpoint-tests-'));
const files = [];
try {
  for (const scenario of evidence.cases) {
    scenario.events.forEach((_, index) => {
      const file = join(dir, 'Replay-' + scenario.id + '-' + (index + 1) + '.t.sol');
      writeFileSync(file, checkpointTest(scenario, index));
      files.push(file);
    });
  }
  const result = spawnSync(process.env.FORGE_BIN || 'forge', ['test', '--json', '--match-contract', '^ReplayCheckpointTest$'], {
    cwd: root, env: { ...process.env, FOUNDRY_TEST: basename(dir) }, encoding: 'utf8', windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr + '\n' + result.stdout.slice(0, 2500));
  const tests = Object.values(JSON.parse(result.stdout)).flatMap((suite) => Object.values(suite.test_results));
  assert(tests.length === files.length && tests.every((t) => t.status === 'Success'), 'Exported test result mismatch');
  console.log('Passed all ' + tests.length + ' exported checkpoint tests.');
} finally {
  for (const file of files) unlinkSync(file);
  rmdirSync(dir);
}
