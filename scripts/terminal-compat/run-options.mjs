import { randomBytes } from 'node:crypto';

export function parseOptions(args) {
  const options = { suite: 'all', seed: 20261206, cases: 12, requireWebgl: false, help: false };
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--help') { options.help = true; continue; }
    if (flag === '--require-webgl') { options.requireWebgl = true; continue; }
    if (!['--suite', '--seed', '--cases', '--output'].includes(flag)) throw new Error(`Unknown option: ${flag}`);
    const value = args[++index];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}`);
    if (flag === '--suite') {
      if (!['all', 'core', 'native', 'electron'].includes(value)) throw new Error('suite must be all, core, native or electron');
      options.suite = value;
    } else if (flag === '--output') options.output = value;
    else if (flag === '--seed' && value === 'random') options.seed = randomBytes(4).readUInt32LE();
    else {
      const maximum = flag === '--seed' ? 0xffffffff : 1000;
      const minimum = flag === '--seed' ? 0 : 1;
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < minimum || Number(value) > maximum) {
        throw new Error(`${flag} must be an integer in ${minimum}..${maximum}`);
      }
      options[flag === '--seed' ? 'seed' : 'cases'] = Number(value);
    }
  }
  return options;
}

// A zero process exit is necessary, but cannot hide an empty or entirely skipped suite.
export function vitestStatus(exitCode, report) {
  if (exitCode !== 0 || !report || report.success !== true || report.numFailedTests > 0 || report.numFailedTestSuites > 0) return 'FAIL';
  // Vitest reports TODO separately from skipped/pending tests. Neither is a
  // verified case, and missing/invalid counters must not imply a clean pass.
  const counts = ['numPassedTests', 'numFailedTests', 'numFailedTestSuites', 'numPendingTests', 'numTodoTests'];
  if (counts.some(key => !Number.isSafeInteger(report[key]) || report[key] < 0)) return 'FAIL';
  const incomplete = report.numPendingTests + report.numTodoTests;
  if (!(report.numPassedTests > 0)) return incomplete > 0 ? 'BLOCKED' : 'FAIL';
  return incomplete > 0 ? 'PARTIAL' : 'PASS';
}

export function aggregateStatus(stages) {
  if (!stages.length || stages.some(stage => stage.status === 'FAIL')) return 'FAIL';
  return stages.every(stage => stage.status === 'PASS') ? 'PASS' : 'PARTIAL';
}
