// @vitest-environment jsdom
// Real component state/handlers; layout, i18n and terminal drawing are stubbed.
import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeAll, beforeEach, afterEach, it, expect, vi } from 'vitest';
import { CHANNELS } from '@shared/protocol';
import { getNotifications, clearNotifications } from '@renderer/stores/notification-store';
import { irisAgentStore } from '@renderer/stores/iris-agent-store';
import type { IrisAgentSessionInfo } from '@shared/types';
import { projectScopeState } from '@renderer/stores/project-scope-state';
import { reconcileProjections } from './projection-reconcile';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), dispatch: vi.fn(), on: vi.fn(() => () => {}) }));
vi.mock('@renderer/cpu', () => ({ pipeline: { dispatch: mocks.dispatch } }));
vi.mock('@renderer/i18n', () => ({ translate: (key: string) => key }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@renderer/stores/settings-store', () => ({ getSettings: () => null, useSettings: () => null }));
vi.mock('@renderer/components/ui/confirm-dialog', () => ({ alertDialog: vi.fn(), confirmDialog: vi.fn() }));
vi.mock('@renderer/components/ui/button', () => ({ Button: ({ children, onClick, disabled, title, type }: any) =>
  createElement('button', { onClick, disabled, title, type }, children) }));
vi.mock('@renderer/components/ui/dialog', () => ({
  Dialog: ({ children, open }: any) => open ? createElement(Fragment, null, children) : null,
  DialogContent: ({ children }: any) => createElement('section', null, children),
  DialogHeader: ({ children }: any) => createElement('div', null, children),
  DialogTitle: ({ children }: any) => createElement('h1', null, children),
}));
vi.mock('@renderer/components/ui/tooltip', () => ({
  Tooltip: ({ children }: any) => createElement(Fragment, null, children),
  TooltipTrigger: ({ children }: any) => createElement(Fragment, null, children),
  TooltipContent: () => null,
}));
vi.mock('@renderer/terminal/xterm-adapter', () => ({ BrowserXtermAdapter: class {} }));
vi.mock('@renderer/components/terminal/TerminalSurface', () => ({ TerminalSurface: () => null }));
vi.mock('@renderer/components/agent/AgentWorkbenchDialog', () => ({
  AgentWorkbenchDialog: ({ actions, children }: any) => createElement('section', null, actions, children),
  AgentStatusBadge: () => null,
}));

let AssetPanel: typeof import('@renderer/components/doc/AssetPanel').AssetPanel;
let AgentTaskDialog: typeof import('@renderer/components/agent/AgentTaskDialog').AgentTaskDialog;
let projectStore: typeof import('@renderer/stores/project-store').projectStore;
let root: Root;
let host: HTMLDivElement;
beforeAll(async () => {
  Object.assign(window, { api: { invoke: mocks.invoke, on: mocks.on } });
  ({ projectStore } = await import('@renderer/stores/project-store'));
  ({ AssetPanel } = await import('@renderer/components/doc/AssetPanel'));
  ({ AgentTaskDialog } = await import('@renderer/components/agent/AgentTaskDialog'));
});
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.invoke.mockReset(); mocks.dispatch.mockReset(); mocks.on.mockClear(); clearNotifications();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); clearNotifications(); vi.restoreAllMocks(); });

function deferred() {
  let resolve!: (value: unknown) => void; let reject!: (error: unknown) => void;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const scope = { root: 'E:/audit/a', generation: 501 };
function opened() {
  projectStore.handleOpened({ scope, sessions: [], scan: { projectRoot: scope.root, projectName: 'audit', hasIris: true,
    scannedAt: 1, layoutError: null, workspaces: [{ path: '.iris/default', name: 'audit', isDefault: true, sections: [], docs: [],
      quickAccess: { workspacePath: '.iris/default', manifestPath: '.iris/default/quick-access.txt', exists: false, entries: [], diagnostics: [] } }] } });
  irisAgentStore.reset([{
    id: 'agent-1', projectRoot: scope.root, projectGeneration: scope.generation,
    revision: 1, state: 'ready',
  } as IrisAgentSessionInfo], scope);
}

it('AssetPanel for document B discards the late error from document A after B succeeds', async () => {
  opened();
  const old = deferred(); const current = deferred();
  mocks.invoke.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  await act(async () => root.render(createElement(AssetPanel, { docPath: '.iris/default/issue/a.md', open: true, onOpenChange: () => {} })));
  await act(async () => root.render(createElement(AssetPanel, { docPath: '.iris/default/issue/b.md', open: true, onOpenChange: () => {} })));
  expect(mocks.invoke.mock.calls.map(([channel, payload]) => [channel, payload.docPath])).toEqual([
    [CHANNELS.ASSET_LIST, '.iris/default/issue/a.md'], [CHANNELS.ASSET_LIST, '.iris/default/issue/b.md'],
  ]);
  await act(async () => current.resolve({ docPath: '.iris/default/issue/b.md', directoryPath: '.iris/default/issue/b.assets', assets: [], artifacts: [] }));
  expect(host.textContent).not.toContain('old document A failed');
  await act(async () => old.reject(new Error('old document A failed')));
  expect(host.textContent).not.toContain('old document A failed');
});

async function showAssetFiles() {
  opened();
  const docPath = '.iris/default/issue/a.md';
  const directoryPath = '.iris/default/issue/a.assets';
  const files = ['guide.pdf', 'Preview.cmd', 'missing.zip'].map(name => ({
    name, path: 'dist/' + name, kind: 'file', origin: 'project', exists: name !== 'missing.zip', size: 42,
  }));
  mocks.invoke.mockResolvedValue({
    docPath, directoryPath, artifacts: files,
    assets: [{ ...files[0], path: directoryPath + '/guide.pdf', absolutePath: scope.root + '/' + directoryPath + '/guide.pdf' }],
  });
  const props = { docPath, open: true, onOpenChange: () => {} };
  await act(async () => root.render(createElement(AssetPanel, props)));
  return { props, directoryPath, button: (selector: string) => host.querySelector<HTMLButtonElement>(selector)! };
}

it('opens PDFs from either tab, keeps the request local on error and allows retry', async () => {
  const { props, directoryPath, button } = await showAssetFiles();
  expect(host.querySelectorAll('[data-action="open-default"]')).toHaveLength(1);
  expect(host.querySelector('[data-error="true"] .asset-launch')?.getAttribute('data-action')).toBe('repair');
  await act(async () => button('[data-system="open"] .asset-target').click());
  expect(mocks.dispatch).toHaveBeenCalledWith('shell.open-artifact-path', {
    docPath: props.docPath, targetPath: 'dist/guide.pdf', childPath: '',
  });
  await act(async () => button('[data-tab="resources"]').click());
  await act(async () => button('[data-action="layout"]').click());
  mocks.dispatch.mockRejectedValueOnce(new Error('[shell:open-path] No association'));
  const open = button('[data-grid="true"] [data-system="open"] .asset-target');
  await act(async () => open.click());
  expect(mocks.dispatch).toHaveBeenLastCalledWith('shell.open-project-item', { path: directoryPath + '/guide.pdf' });
  expect(host.querySelector('.asset-footer')?.textContent).toContain('assets.openFailed');
  expect(host.querySelector('.asset-footer')?.textContent).toContain('assets.reveal');
  expect(open.disabled).toBe(false);
  await act(async () => open.click());
  expect(host.querySelector('.asset-footer')?.textContent).not.toContain('assets.openFailed');
  expect(mocks.dispatch).toHaveBeenCalledTimes(3);
});

it('routes keyboard and mouse launches of scripts through the same explicit confirmation', async () => {
  const { button } = await showAssetFiles();
  const script = button('[data-primary="reveal"] .asset-target');
  const press = (params: KeyboardEventInit) => script.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...params }));
  await act(async () => { press({ ctrlKey: true, repeat: true }); });
  expect(host.textContent).not.toContain('assets.confirmRun');
  for (const shortcut of [{ ctrlKey: true }, { metaKey: true }]) {
    await act(async () => { expect(press(shortcut)).toBe(false); });
    expect(host.textContent).toContain('assets.confirmRun');
    await act(async () => button('.asset-confirm button[type="button"]').click());
  }
  await act(async () => button('[data-action="run"]').click());
  expect(mocks.dispatch).not.toHaveBeenCalled();
  await act(async () => button('.asset-confirm button[type="submit"]').click());
  expect(mocks.dispatch).toHaveBeenCalledTimes(1);
  expect(mocks.dispatch).toHaveBeenCalledWith('shell.open-artifact-path', expect.objectContaining({ targetPath: 'dist/Preview.cmd' }));
});

it('never opens a file after a failed save or after the panel that requested the save has closed', async () => {
  const { props, button } = await showAssetFiles();
  const { editorStore } = await import('@renderer/stores/editor-store');
  const pending = deferred();
  const save = vi.spyOn(editorStore, 'flushBeforeSwitch')
    .mockResolvedValueOnce(false).mockImplementationOnce(async () => { await pending.promise; return true; });
  const open = button('[data-action="open-default"]');
  await act(async () => open.click());
  expect(save).toHaveBeenCalledWith('before-external-action');
  expect(host.textContent).toContain('assets.saveFirst');
  await act(async () => open.click());
  await act(async () => root.render(createElement(AssetPanel, { ...props, open: false })));
  await act(async () => pending.resolve(true));
  expect(mocks.dispatch).not.toHaveBeenCalled();
});

it('the real task cancel button becomes available after a rejected request', async () => {
  opened(); mocks.invoke.mockRejectedValueOnce(new Error('cancel failed'));
  const task = { taskId: 'task-1', title: 'task', command: 'echo audit', cwd: '.', status: 'running', outputBytes: 0 };
  await act(async () => root.render(createElement(AgentTaskDialog, { sessionId: 'agent-1', task: task as any, onClose: () => {} })));
  const button = Array.from(host.querySelectorAll('button')).find(el => el.textContent === '取消任务')!;
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
  expect(getNotifications()).toMatchObject([{ message: 'cancel failed', title: '后台任务取消失败' }]);
  expect(button.textContent).toBe('取消任务');
  expect(button.disabled).toBe(false);

  mocks.invoke.mockResolvedValueOnce(irisAgentStore.get().sessions[0]);
  await act(async () => button.click());
  expect(mocks.invoke).toHaveBeenCalledTimes(2);
  expect(button.textContent).toContain('取消中');
  expect(button.disabled).toBe(true);
  expect(getNotifications()).toHaveLength(0);
  await act(async () => root.render(createElement(AgentTaskDialog, {
    sessionId: 'agent-1', task: { ...task, status: 'completed' } as any, onClose: () => {},
  })));
  expect(host.textContent).not.toContain('取消中');
});

it('an older refresh cannot restore an error after a watcher refresh succeeds', async () => {
  opened();
  const old = deferred(); const current = deferred();
  mocks.invoke.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  const path = '.iris/default/issue/a.md';
  await act(async () => root.render(createElement(AssetPanel, { docPath: path, open: true, onOpenChange: () => {} })));
  const listener = (mocks.on.mock.calls[0] as unknown as [string, (event: unknown) => void])[1];
  await act(async () => listener({ projectRoot: scope.root, projectGeneration: scope.generation, changes: [{ path, kind: 'change' }] }));
  await act(async () => current.resolve({ directoryPath: '.iris/default/issue/a.assets', assets: [], artifacts: [] }));
  await act(async () => old.reject(new Error('older refresh failed')));
  expect(host.textContent).not.toContain('older refresh failed');
  expect(mocks.invoke).toHaveBeenCalledTimes(2);
});

it('AssetPanel observes companion changes before its initial inventory returns', async () => {
  opened();
  const initial = deferred();
  const path = '.iris/default/issue/a.md';
  const directoryPath = '.iris/default/issue/a.assets';
  mocks.invoke.mockReturnValueOnce(initial.promise).mockResolvedValue({
    docPath: path, directoryPath, assets: [],
    artifacts: [{ path: 'latest.txt', name: 'latest.txt', exists: false, kind: 'file' }],
  });
  await act(async () => root.render(createElement(AssetPanel, { docPath: path, open: true, onOpenChange: () => {} })));
  const listener = (mocks.on.mock.calls[0] as unknown as [string, (event: unknown) => void])[1];
  await act(async () => listener({ projectRoot: scope.root, projectGeneration: scope.generation,
    changes: [{ path: `${directoryPath}/artifacts.txt`, kind: 'add' }] }));
  expect(mocks.invoke).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[aria-label="latest.txt"]')).not.toBeNull();
  await act(async () => initial.resolve({ docPath: path, directoryPath, assets: [], artifacts: [] }));
  expect(host.querySelector('[aria-label="latest.txt"]')).not.toBeNull();
});

it('AssetPanel refreshes on resync, ancestor removal and reconciliation without accepting stale scope events', async () => {
  opened();
  const path = '.iris/default/issue/a.md';
  mocks.invoke.mockResolvedValue({ docPath: path, directoryPath: '.iris/default/issue/a.assets', assets: [], artifacts: [] });
  await act(async () => root.render(createElement(AssetPanel, { docPath: path, open: true, onOpenChange: () => {} })));
  const listener = (mocks.on.mock.calls[0] as unknown as [string, (event: unknown) => void])[1];
  await act(async () => listener({ projectRoot: scope.root, projectGeneration: scope.generation,
    changes: [], resync: 'watcher-ready' }));
  await act(async () => listener({ projectRoot: scope.root, projectGeneration: scope.generation,
    changes: [{ path: '.iris/default/issue', kind: 'unlinkDir' }] }));
  await act(async () => reconcileProjections());
  expect(mocks.invoke).toHaveBeenCalledTimes(4);
  await act(async () => listener({ projectRoot: scope.root, projectGeneration: scope.generation - 1,
    changes: [], resync: 'watcher-ready' }));
  expect(mocks.invoke).toHaveBeenCalledTimes(4);
});

it('AssetPanel reconciliation keeps slow reads alive and refreshes without a loading flash', async () => {
  opened();
  const path = '.iris/default/issue/a.md';
  const inventory = { docPath: path, directoryPath: '.iris/default/issue/a.assets', assets: [], artifacts: [] };
  const initial = deferred();
  const background = deferred();
  mocks.invoke.mockReturnValueOnce(initial.promise).mockReturnValueOnce(background.promise);
  await act(async () => root.render(createElement(AssetPanel, { docPath: path, open: true, onOpenChange: () => {} })));
  await act(async () => { reconcileProjections(); reconcileProjections(); });
  expect(mocks.invoke).toHaveBeenCalledTimes(1);
  await act(async () => initial.resolve(inventory));
  await act(async () => reconcileProjections());
  expect(mocks.invoke).toHaveBeenCalledTimes(2);
  expect(host.querySelector('.animate-spin')).toBeNull();
  await act(async () => reconcileProjections());
  expect(mocks.invoke).toHaveBeenCalledTimes(2);
  await act(async () => background.resolve(inventory));
});

it('AssetPanel retries a hung inventory and rejects its late failure', async () => {
  opened();
  const path = '.iris/default/issue/a.md';
  const initial = deferred();
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  mocks.invoke.mockReturnValueOnce(initial.promise).mockResolvedValue({
    docPath: path, directoryPath: '.iris/default/issue/a.assets', assets: [], artifacts: [],
  });
  await act(async () => root.render(createElement(AssetPanel, { docPath: path, open: true, onOpenChange: () => {} })));
  now.mockReturnValue(16_000);
  await act(async () => reconcileProjections());
  expect(mocks.invoke).toHaveBeenCalledTimes(2);
  expect(host.querySelector('.animate-spin')).toBeNull();
  await act(async () => initial.reject(new Error('late hung inventory')));
  expect(host.textContent).not.toContain('late hung inventory');
});

it('the same document path in a new project does not inherit the old resource error', async () => {
  opened();
  const old = deferred();
  mocks.invoke.mockReturnValueOnce(old.promise).mockResolvedValue({ assets: [], artifacts: [] });
  await act(async () => root.render(createElement(AssetPanel, { docPath: '.iris/default/issue/a.md', open: true, onOpenChange: () => {} })));
  const next = { root: 'E:/audit/b', generation: 502 };
  await act(async () => projectScopeState.set(next));
  await act(async () => old.reject(new Error('old project error')));
  expect(mocks.invoke).toHaveBeenCalledTimes(2);
  expect(mocks.invoke.mock.calls[1]![1]).toMatchObject({ expectedScope: next });
  expect(host.textContent).not.toContain('old project error');
});

it('closing and reopening the panel retires a pending path picker without linking its result', async () => {
  opened();
  const picker = deferred();
  mocks.invoke.mockImplementation((channel: string) => channel === CHANNELS.DIALOG_PICK_ARTIFACT_PATH
    ? picker.promise : Promise.resolve({ directoryPath: '.iris/default/issue/a.assets', assets: [], artifacts: [] }));
  const props = { docPath: '.iris/default/issue/a.md', open: true, onOpenChange: () => {} };
  await act(async () => root.render(createElement(AssetPanel, props)));
  await act(async () => host.querySelector<HTMLButtonElement>('[data-tab="artifacts"]')!.click());
  await act(async () => host.querySelector('[data-action="add"]')!.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
  await act(async () => document.querySelector<HTMLElement>('[data-action="register-file"]')!.click());
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.DIALOG_PICK_ARTIFACT_PATH, expect.objectContaining({ kind: 'file' }));
  await act(async () => root.render(createElement(AssetPanel, { ...props, open: false })));
  await act(async () => root.render(createElement(AssetPanel, props)));
  await act(async () => picker.resolve('E:/external/file.txt'));
  expect(mocks.dispatch).not.toHaveBeenCalled();
});

it('a delayed file read cannot import into a document or project after its panel is retired', async () => {
  opened();
  const bytes = deferred();
  mocks.invoke.mockResolvedValue({ directoryPath: '.iris/default/issue/a.assets', assets: [], artifacts: [] });
  const props = { docPath: '.iris/default/issue/a.md', open: true, onOpenChange: () => {} };
  await act(async () => root.render(createElement(AssetPanel, props)));
  const input = host.querySelector('input[type="file"]')!;
  Object.defineProperty(input, 'files', { value: [{ name: 'test.png', type: 'image/png', arrayBuffer: () => bytes.promise }] });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  await act(async () => root.render(createElement(AssetPanel, { ...props, docPath: '.iris/default/issue/b.md' })));
  await act(async () => bytes.resolve(new Uint8Array([1]).buffer));
  expect(mocks.dispatch).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain('Asset import belongs');
});
