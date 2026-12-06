#!/usr/bin/env node
import { spawn, execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { arch, platform, release } from 'node:os';
import { parseOptions, vitestStatus, aggregateStatus } from './run-options.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
let options;
try { options = parseOptions(process.argv.slice(2)); }
catch (error) { console.error(error.message); process.exit(2); }
if (options.help) {
  console.log(`Terminal compatibility automation (run from any directory)
  npm run test:terminal -- [--suite all|core|native|electron]
    [--seed <uint32>|random] [--cases <1..1000>] [--require-webgl] [--output <directory>]
Defaults: all, seed 20261206, 12 cases. Each invocation creates a new run directory.
PASS = selected automated checks passed; PARTIAL = some checks unsupported/skipped.
FAIL exits 1; invalid CLI exits 2; --require-webgl makes unavailable WebGL fail.
Logs, environment, JSON, JUnit and Electron diagnostics are retained under .cache/terminal-compat.
This does not certify OS IME, hardware GPU appearance or third-party TUIs.`);
  process.exit(0);
}
const directory = join(resolve(root, options.output ?? '.cache/terminal-compat'), `${new Date().toISOString().replaceAll(':', '-')}-${process.pid}`);
mkdirSync(directory, { recursive: true });
const git = (...args) => { try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim(); } catch { return null; } };
const environment = {
  startedAt: new Date().toISOString(), platform: platform(), release: release(), arch: arch(), node: process.version,
  commit: git('rev-parse', 'HEAD'), dirty: Boolean(git('status', '--porcelain')), options,
  versions: Object.fromEntries(['electron', '@xterm/xterm', '@xterm/headless', 'node-pty', 'vitest'].map(name => {
    try { return [name, JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version]; }
    catch { return [name, null]; }
  })),
};
writeFileSync(join(directory, 'environment.json'), JSON.stringify(environment, null, 2));
console.log(`Terminal compatibility: seed=${options.seed} cases=${options.cases}\nArtifacts: ${directory}`);
const env = { ...process.env, IRIS_TERMINAL_SEED: String(options.seed), IRIS_TERMINAL_CASES: String(options.cases) };
delete env.ELECTRON_RUN_AS_NODE;
const stages = [];
let activeChild;
let interrupted = false;
function stopChild() {
  if (!activeChild?.pid) return;
  if (process.platform === 'win32') {
    try { execFileSync('taskkill.exe', ['/pid', String(activeChild.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }); } catch { /* already exited */ }
  } else {
    const group = activeChild.pid;
    // Give the Electron wrapper time to clean up its separately owned process
    // group. An immediate SIGKILL here would bypass that cleanup handler.
    try { process.kill(-group, 'SIGTERM'); } catch { /* already exited */ }
    setTimeout(() => { try { process.kill(-group, 'SIGKILL'); } catch { /* already exited */ } }, 3000);
  }
}
const interrupt = () => { interrupted = true; stopChild(); };
process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);
async function run(name, args, timeoutMs) {
  const started = Date.now();
  const log = join(directory, `${name}.log`);
  writeFileSync(log, '');
  writeFileSync(join(directory, `${name}-command.json`), JSON.stringify({ executable: process.execPath, args, cwd: root, seed: options.seed, cases: options.cases }, null, 2));
  let timedOut = false;
  const code = await new Promise(resolveExit => {
    const child = spawn(process.execPath, args, { cwd: root, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    activeChild = child;
    const timer = setTimeout(() => { timedOut = true; stopChild(); }, timeoutMs);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { appendFileSync(log, bytes); process.stdout.write(bytes); });
    child.once('error', error => { appendFileSync(log, String(error)); clearTimeout(timer); resolveExit(1); });
    child.once('close', code => { clearTimeout(timer); resolveExit(code ?? 1); });
  });
  activeChild = undefined;
  return { name, exitCode: code, timedOut, durationMs: Date.now() - started, log };
}
function readJson(name) { try { return JSON.parse(readFileSync(join(directory, name), 'utf8')); } catch { return null; } }
const core = [
  'src/main/terminal/', 'src/shared/terminal/', 'src/renderer/terminal/',
  'src/main/terminal-session-', 'src/main/session-lifecycle.test.ts', 'src/main/snapshot-seq.test.ts',
  'src/main/agent/command-pty', 'src/main/agent/supervision.test.ts',
  'src/renderer/lib/session-io.test.ts', 'src/renderer/lib/session-close-outcome.test.ts',
  'src/renderer/lib/session-projection.test.ts', 'src/renderer/lib/session-viewport.test.ts',
  'src/renderer/lib/terminal-dims.test.ts', 'src/shared/terminal-keybindings.test.ts',
];
try {
  for (const suite of options.suite === 'all' ? ['core', 'native', 'electron'] : [options.suite]) {
    if (interrupted) break;
    if (suite === 'electron') {
      const stage = await run(suite, ['scripts/terminal-compat/electron.mjs', '--output', directory, ...(options.requireWebgl ? ['--require-webgl'] : [])], 180_000);
      const report = readJson('electron-result.json');
      stages.push({ ...stage, status: stage.exitCode !== 0 || stage.timedOut || !['PASS', 'BLOCKED'].includes(report?.status) ? 'FAIL' : report.status, report: 'electron-result.json' });
    } else {
      const filters = suite === 'core' ? [...core, '--exclude', '**/*.native.test.ts'] : [
        'src/main/terminal-session-manager.native.test.ts', 'src/main/agent/command-pty.native.test.ts', 'src/main/terminal/terminal-compat.native.test.ts',
      ];
      const stage = await run(suite, ['node_modules/vitest/vitest.mjs', 'run', ...filters,
        '--reporter=default', '--reporter=json', '--reporter=junit',
        `--outputFile.json=${join(directory, `${suite}.json`)}`, `--outputFile.junit=${join(directory, `${suite}.xml`)}`,
      ], Math.min(1_200_000, 180_000 + options.cases * 2000));
      const report = readJson(`${suite}.json`);
      stages.push({ ...stage, status: stage.timedOut ? 'FAIL' : vitestStatus(stage.exitCode, report),
        passed: report?.numPassedTests ?? 0, failed: report?.numFailedTests ?? 0, skipped: report?.numPendingTests ?? 0, todo: report?.numTodoTests ?? 0 });
    }
    // Continue independent layers after a failure to preserve all available evidence.
  }
} catch (error) { stages.push({ name: 'runner', status: 'FAIL', error: String(error.stack ?? error) }); }
if (interrupted) stages.push({ name: 'interrupted', status: 'FAIL' });
const status = aggregateStatus(stages);
const summary = { status, environment, finishedAt: new Date().toISOString(), stages,
  reproduce: `npm run test:terminal -- --suite ${options.suite} --seed ${options.seed} --cases ${options.cases}${options.requireWebgl ? ' --require-webgl' : ''}`,
  limitations: ['OS IME and external drag/drop are not certified', 'GPU screenshots are diagnostics, not pixel-perfect acceptance', 'Native ConPTY cases are Windows-only; skipped cases remain visible'],
};
writeFileSync(join(directory, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(`\nTerminal compatibility ${status}\n${summary.reproduce}\n${join(directory, 'summary.json')}`);
process.exitCode = status === 'FAIL' ? 1 : 0;
