// Shared local/CI entry point. Linux callers need a display (xvfb-run -a).
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const directory = resolve('.cache/ci');
mkdirSync(directory, { recursive: true });
const environment = { node: process.version, platform: process.platform, arch: process.arch,
  sha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), runner: process.env.RUNNER_OS ?? null };
writeFileSync(join(directory, 'environment.json'), JSON.stringify(environment, null, 2));
console.log(environment);
const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run via npm run verify');
const commands = [
  ['electron', process.execPath, ['node_modules/electron/install.js']],
  ['metadata', process.execPath, [npm, 'run', 'metadata:check']],
  ['release-checks', process.execPath, ['--test', 'scripts/release-artifacts.test.mjs', 'scripts/release-promote.test.mjs', 'scripts/generate-third-party-notices.test.mjs']],
  ['terminal-harness', process.execPath, ['--test', 'scripts/terminal-compat/run-options.test.mjs']],
  ['terminal-fixture-types', process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', '-p', 'scripts/terminal-compat/tsconfig.json']],
  ...(process.platform === 'win32' ? [['licenses', process.execPath, [npm, 'run', 'licenses:check']]] : []),
  ['tests', process.execPath, [npm, 'test', '--', '--reporter=default', '--reporter=junit', `--outputFile.junit=${join(directory, 'tests.xml')}`]],
  // build includes typecheck and the static boundary checks, exactly once.
  ...['build', 'agent:worker-check', 'check:renderer-lifecycle', 'check:ipc-bridge', 'smoke', 'smoke:window-close', 'smoke:terminal']
    .map(name => [name, process.execPath, [npm, 'run', name]]),
];
for (const [name, executable, args] of commands) {
  const log = join(directory, `${name.replaceAll(':', '-')}.log`);
  writeFileSync(log, '');
  console.log(`::group::${name}`);
  const code = await new Promise((resolveExit, reject) => {
    const child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => {
      appendFileSync(log, bytes);
      process.stdout.write(bytes);
    });
    child.once('error', reject);
    child.once('close', code => resolveExit(code ?? 1));
  });
  console.log('::endgroup::');
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${name}: ${code === 0 ? 'PASS' : 'FAIL'}\n`);
  if (code !== 0) { process.exitCode = code; break; }
}
