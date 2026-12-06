import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOptions, vitestStatus, aggregateStatus } from './run-options.mjs';

test('accepts reproducible bounds and rejects silently truncated/random invalid inputs', () => {
  assert.equal(parseOptions(['--seed', '0']).seed, 0);
  assert.equal(parseOptions(['--seed', '4294967295', '--cases', '1000']).cases, 1000);
  for (const args of [['--seed', '-1'], ['--seed', '4294967296'], ['--cases', '0'], ['--cases', '1001'], ['--cases', '1.5'], ['--seed', '1e3'], ['--suite', 'typo'], ['--output'], ['--typo']]) {
    assert.throws(() => parseOptions(args), undefined, JSON.stringify(args));
  }
  const seed = parseOptions(['--seed', 'random']).seed;
  assert.ok(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff);
});

test('does not promote skips, missing reports, failed suites or zero tests to PASS', () => {
  const passing = { success: true, numPassedTests: 1, numFailedTests: 0, numFailedTestSuites: 0, numPendingTests: 0, numTodoTests: 0 };
  assert.equal(vitestStatus(0, passing), 'PASS');
  assert.equal(vitestStatus(0, { ...passing, numPendingTests: 1 }), 'PARTIAL');
  assert.equal(vitestStatus(0, { ...passing, numTodoTests: 1 }), 'PARTIAL');
  assert.equal(vitestStatus(0, { ...passing, numPassedTests: 0, numTodoTests: 1 }), 'BLOCKED');
  assert.equal(vitestStatus(0, { ...passing, numPassedTests: 0, numPendingTests: 1 }), 'BLOCKED');
  for (const report of [null, { ...passing, numFailedTestSuites: 1 }, { ...passing, numPassedTests: 0 }, { ...passing, success: false },
    { ...passing, numTodoTests: undefined }, { ...passing, numPassedTests: '1' }, { ...passing, numPendingTests: -1 }]) {
    assert.equal(vitestStatus(0, report), 'FAIL');
  }
  assert.equal(vitestStatus(1, passing), 'FAIL');
  assert.equal(aggregateStatus([]), 'FAIL');
  assert.equal(aggregateStatus([{ status: 'PASS' }, { status: 'BLOCKED' }]), 'PARTIAL');
  assert.equal(aggregateStatus([{ status: 'PASS' }, { status: 'FAIL' }]), 'FAIL');
});
