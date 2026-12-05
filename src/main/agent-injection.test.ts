import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const paths = vi.hoisted(() => ({ home: '' }));
vi.mock('./platform/paths', () => ({ irisHomeDir: () => join(paths.home, '.iris') }));
vi.mock('./logger', () => ({ logger: { info: vi.fn() } }));
import { focusScriptPath, hookCommand, injectionState, installHook, removeHook, POSIX_FOCUS_CONTEXT_SCRIPT } from './agent-injection';

beforeEach(async () => { paths.home = await fs.mkdtemp(join(tmpdir(), 'iris-agy-')); });
afterEach(async () => { await fs.rm(paths.home, { recursive: true, force: true }); });

it('installs, detects, repairs and removes agy hooks while retaining unrelated configuration', async () => {
  const path = join(paths.home, '.gemini', 'config', 'hooks.json');
  await fs.mkdir(join(paths.home, '.gemini', 'config'), { recursive: true });
  const foreign = { other: { SessionStart: [{ command: 'echo other' }] } };
  await fs.writeFile(path, JSON.stringify(foreign));
  expect(await installHook('agy')).toMatchObject({ configPath: path, state: 'configured' });
  const config = JSON.parse(await fs.readFile(path, 'utf8'));
  expect(config['iris-context'].SessionStart).toEqual([{ type: 'command', command: hookCommand('agy') }]);
  config['iris-context'].enabled = false;
  config['iris-context'].SessionStart.push({ command: 'echo retained' });
  await fs.writeFile(path, JSON.stringify(config));
  expect((await injectionState()).clis.find((cli) => cli.id === 'agy')?.state).toBe('stale');
  await installHook('agy');
  await installHook('agy');
  expect((await injectionState()).clis.find((cli) => cli.id === 'agy')?.state).toBe('configured');
  await removeHook('agy');
  expect(JSON.parse(await fs.readFile(path, 'utf8'))).toEqual({
    ...foreign, 'iris-context': { enabled: true, SessionStart: [{ command: 'echo retained' }] },
  });
});

it('refuses malformed agy definitions without overwriting the file', async () => {
  const path = join(paths.home, '.gemini', 'config', 'hooks.json');
  await fs.mkdir(join(paths.home, '.gemini', 'config'), { recursive: true });
  const text = '{"iris-context":{"SessionStart":"invalid"}}';
  await fs.writeFile(path, text);
  await expect(installHook('agy')).rejects.toThrow();
  await expect(removeHook('agy')).rejects.toThrow();
  expect(await fs.readFile(path, 'utf8')).toBe(text);
});

it('emits valid agy JSON with Unicode and quotes, and no steps outside Iris', async () => {
  await installHook('agy');
  await fs.writeFile(join(paths.home, 'focus.md'), '中文 "quoted" \\path\tvalue\nnext line');
  const run = (focus: string) => JSON.parse(execFileSync(
    process.platform === 'win32' ? 'powershell.exe' : 'sh',
    process.platform === 'win32'
      ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', focusScriptPath(), '-Antigravity']
      : [focusScriptPath(), '--antigravity'],
    { cwd: paths.home, encoding: 'utf8', env: { ...process.env, FOCUS_DOC: focus, IRIS_WORKSPACE_PATH: '' } },
  ));
  expect(run('focus.md').injectSteps[0].systemMessage.systemMessage).toContain('中文 "quoted" \\path\tvalue');
  expect(run('').injectSteps).toEqual([]);
});

it.skipIf(process.platform !== 'win32')('emits valid JSON from the POSIX adapter using Git Bash', async () => {
  const bash = 'C:/Program Files/Git/bin/bash.exe';
  try { await fs.access(bash); } catch { return; }
  const script = join(paths.home, 'focus.sh');
  await fs.writeFile(script, POSIX_FOCUS_CONTEXT_SCRIPT);
  await fs.writeFile(join(paths.home, 'focus.md'), '中文 "quoted" \\path\tvalue');
  const output = execFileSync(bash, [script, '--antigravity'], {
    cwd: paths.home, encoding: 'utf8', env: { ...process.env, FOCUS_DOC: 'focus.md', IRIS_WORKSPACE_PATH: '' },
  });
  expect(JSON.parse(output).injectSteps[0].systemMessage.systemMessage).toContain('中文 "quoted" \\path\tvalue');
});
