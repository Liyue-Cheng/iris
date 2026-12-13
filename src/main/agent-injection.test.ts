import { execFileSync } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const paths = vi.hoisted(() => ({ home: '' }));
vi.mock('./platform/paths', () => ({ irisHomeDir: () => join(paths.home, '.iris') }));
vi.mock('./logger', () => ({ logger: { info: vi.fn() } }));
import { focusScriptPath, hookCommand, injectionState, installHook, removeHook, FOCUS_CONTEXT_SCRIPT, POSIX_FOCUS_CONTEXT_SCRIPT } from './agent-injection';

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
    { cwd: paths.home, encoding: 'utf8', env: { ...process.env, IRIS_PROJECT_ROOT: '', FOCUS_DOC: focus, IRIS_WORKSPACE_PATH: '' } },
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
    cwd: paths.home, encoding: 'utf8', env: { ...process.env, IRIS_PROJECT_ROOT: '', FOCUS_DOC: 'focus.md', IRIS_WORKSPACE_PATH: '' },
  });
  expect(JSON.parse(output).injectSteps[0].systemMessage.systemMessage).toContain('中文 "quoted" \\path\tvalue');
});

const gitBash = 'C:/Program Files/Git/bin/bash.exe';
const runtimes = [
  {
    name: 'PowerShell', executable: 'powershell.exe', file: 'focus.ps1',
    script: `\uFEFF${FOCUS_CONTEXT_SCRIPT}`,
    args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File'], agyFlag: '-Antigravity',
    available: process.platform === 'win32',
  },
  {
    name: 'POSIX', executable: process.platform === 'win32' ? gitBash : 'sh', file: 'focus.sh',
    script: POSIX_FOCUS_CONTEXT_SCRIPT, args: [], agyFlag: '--antigravity',
    available: process.platform !== 'win32' || existsSync(gitBash),
  },
];

for (const runtime of runtimes) {
  describe.skipIf(!runtime.available)(`${runtime.name} project root resolution`, () => {
    const focus = '.iris/default/issue/定位 untitled.md';
    let root: string;
    let hookCwd: string;
    let script: string;

    beforeEach(async () => {
      const project = join(paths.home, '项目 [root] with spaces');
      root = runtime.name === 'POSIX' ? project.replaceAll('\\', '/') : project;
      hookCwd = join(paths.home, 'config');
      script = join(paths.home, runtime.file);
      await fs.mkdir(join(project, '.iris/default/issue'), { recursive: true });
      await fs.mkdir(join(hookCwd, '.iris/default/issue'), { recursive: true });
      await fs.writeFile(join(project, focus), 'Correct project document / 正确文档');
      await fs.writeFile(join(hookCwd, focus), 'Decoy document in hook cwd');
      await fs.writeFile(script, runtime.script);
    });

    function run(mode: string, context: { root?: string; focus?: string; workspace?: string }): string {
      const env = { ...process.env };
      delete env.IRIS_PROJECT_ROOT;
      delete env.FOCUS_DOC;
      delete env.IRIS_WORKSPACE_PATH;
      if (context.root !== undefined) env.IRIS_PROJECT_ROOT = context.root;
      if (context.focus !== undefined) env.FOCUS_DOC = context.focus;
      if (context.workspace !== undefined) env.IRIS_WORKSPACE_PATH = context.workspace;
      const output = execFileSync(runtime.executable, [
        ...runtime.args, script, ...(mode === 'agy' ? [runtime.agyFlag] : []),
      ], { cwd: hookCwd, env, encoding: 'utf8' });
      if (mode !== 'agy') return output;
      const { injectSteps } = JSON.parse(output);
      return injectSteps.map((step: { systemMessage: { systemMessage: string } }) => step.systemMessage.systemMessage).join('\n');
    }

    it.each(['plain', 'agy'])('uses the session project root instead of hook cwd (%s)', (mode) => {
      const output = run(mode, { root, focus });
      expect(output).toContain(`project root: ${root}; focused document: ${focus}`);
      expect(output).toContain(`<iris-focus path="${focus}">`);
      expect(output).toContain('Correct project document / 正确文档');
      expect(output).not.toContain('Decoy document');
    });

    it.each(['plain', 'agy'])('falls back to cwd for legacy sessions with no root or an empty root (%s)', (mode) => {
      for (const context of [{ focus }, { root: '', focus }]) {
        const output = run(mode, context);
        expect(output).toContain('Decoy document in hook cwd');
        expect(output).not.toContain('Correct project document');
      }
    });

    it.each(['plain', 'agy'])('reports the session root for hubs and stays silent with only a root (%s)', (mode) => {
      const output = run(mode, { root, workspace: '.iris/team' });
      expect(output).toContain(`project root: ${root}; workspace: .iris/team`);
      expect(output).not.toContain('<iris-focus path=');
      expect(run(mode, { root })).toBe('');
    });
  });
}

describe('focus-context completeness reminder', () => {
  // Issue 不阅读issue: a CLI may fold a long hook output into a short preview.
  // The reminder must precede the document body so it survives that cut, and
  // must not tell the agent that a partial snapshot is already "read".
  it.each([
    ['PowerShell', FOCUS_CONTEXT_SCRIPT],
    ['POSIX', POSIX_FOCUS_CONTEXT_SCRIPT],
  ])('asks for the full content ahead of the focused document (%s)', (_name, script) => {
    const reminder = script.indexOf('obtain its full content before any analysis, answer or edit');
    expect(reminder).toBeGreaterThan(-1);
    expect(reminder).toBeLessThan(script.lastIndexOf('<iris-focus path='));
    expect(script).toContain('truncated, folded or separately stored content');
    expect(script).toContain('read the file at FOCUS_DOC');
    expect(script).toContain('tell the user and wait for their direction');
    expect(script).not.toContain('substantive analysis');
    expect(script).not.toContain('do not re-read content already injected');
  });
});
