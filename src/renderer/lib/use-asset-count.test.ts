// @vitest-environment jsdom
// The header badge's data source: one read per document, refreshed only by
// changes to that document or its companion directory.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '@shared/protocol';
import type { FsIrisChangedEvent } from '@shared/types';
import { projectScopeState } from '@renderer/stores/project-scope-state';
import { reconcileProjections } from './projection-reconcile';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn() }));
vi.mock('@renderer/cpu', () => ({ pipeline: { dispatch: vi.fn() } }));

const docPath = '.iris/default/issue/测试 文档.md';
const directory = '.iris/default/issue/测试 文档.assets';
const scope = { root: 'E:/audit', generation: 7 };

let source: typeof import('./use-asset-count');
let root: Root;
let host: HTMLDivElement;
let listener: ((event: FsIrisChangedEvent) => void) | null;
let renders: Array<number | null>;

function Probe({ path, enabled }: { path: string; enabled?: boolean }): null {
  const { inventory } = source.useAssetInventory(path, enabled);
  renders.push(inventory ? source.assetCounts(inventory).badge : null);
  return null;
}

function inventory(assets: number, artifacts: number) {
  return {
    docPath,
    directoryPath: directory,
    assets: Array.from({ length: assets }, (_, index) => ({ path: `${directory}/${index}.png` })),
    artifacts: Array.from({ length: artifacts }, (_, index) => ({ path: `dist/${index}.pdf` })),
  };
}

function changed(path: string, kind: FsIrisChangedEvent['changes'][number]['kind'] = 'change'): FsIrisChangedEvent {
  return { projectRoot: scope.root, projectGeneration: scope.generation, changes: [{ path, kind }] };
}

function deferred() {
  let resolve!: (value: ReturnType<typeof inventory>) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<ReturnType<typeof inventory>>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function mount(props: { path: string; enabled?: boolean }): Promise<void> {
  await act(async () => {
    root.render(createElement(Probe, props));
  });
}

beforeAll(async () => {
  source = await import('./use-asset-count');
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.invoke.mockReset();
  mocks.on.mockReset();
  listener = null;
  renders = [];
  Object.assign(window, {
    api: {
      invoke: mocks.invoke,
      on: mocks.on.mockImplementation((_channel: string, callback: typeof listener) => {
        listener = callback;
        return () => {
          listener = null;
        };
      }),
    },
  });
  projectScopeState.set(scope);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  projectScopeState.set(null);
  Reflect.deleteProperty(window, 'api');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useAssetInventory', () => {
  it('prioritizes registered targets over resource counts, even when the two overlap', async () => {
    mocks.invoke.mockResolvedValue(inventory(2, 1));
    await mount({ path: docPath });

    expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.ASSET_LIST, expect.objectContaining({ docPath }));
    expect(renders.at(-1)).toBe(1);
  });

  it('refreshes when the document or its companion directory changes', async () => {
    mocks.invoke.mockResolvedValueOnce(inventory(1, 0)).mockResolvedValueOnce(inventory(2, 2));
    await mount({ path: docPath });
    expect(renders.at(-1)).toBe(1);

    await act(async () => {
      listener?.(changed(`${directory}/新图.png`));
    });
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
    expect(renders.at(-1)).toBe(2);
  });

  it('ignores changes elsewhere in the project', async () => {
    mocks.invoke.mockResolvedValue(inventory(1, 0));
    await mount({ path: docPath });

    await act(async () => {
      listener?.(changed('.iris/default/issue/另一个.assets/x.png'));
    });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it('stays hidden and never reads when disabled', async () => {
    await mount({ path: docPath, enabled: false });
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(renders.at(-1)).toBeNull();
  });

  it('hides the badge when the read fails', async () => {
    mocks.invoke.mockRejectedValue(new Error('read failed'));
    await mount({ path: docPath });
    expect(renders.at(-1)).toBeNull();
  });

  it.each([
    changed(docPath),
    changed(`${directory}/artifacts.txt`),
    changed(directory, 'addDir'),
    changed(directory, 'unlinkDir'),
    changed('.iris/default/issue', 'unlinkDir'),
    { projectRoot: scope.root, projectGeneration: scope.generation, changes: [], resync: 'watcher-ready' } satisfies FsIrisChangedEvent,
  ])('refreshes for document, manifest, directory and resync changes: %j', async (event) => {
    mocks.invoke.mockResolvedValueOnce(inventory(0, 0)).mockResolvedValueOnce(inventory(1, 2));
    await mount({ path: docPath });
    await act(async () => listener?.(event));
    expect(renders.at(-1)).toBe(2);
  });

  it('does not let a slow initial inventory overwrite a newer watcher result', async () => {
    const initial = deferred();
    mocks.invoke.mockReturnValueOnce(initial.promise).mockResolvedValueOnce(inventory(3, 1));
    await mount({ path: docPath });
    await act(async () => listener?.(changed(`${directory}/artifacts.txt`)));
    expect(renders.at(-1)).toBe(1);
    await act(async () => initial.resolve(inventory(0, 0)));
    expect(renders.at(-1)).toBe(1);
  });

  it('does not let an old read failure hide a newer count', async () => {
    const initial = deferred();
    mocks.invoke.mockReturnValueOnce(initial.promise).mockResolvedValueOnce(inventory(2, 0));
    await mount({ path: docPath });
    await act(async () => listener?.(changed(docPath)));
    await act(async () => initial.reject(new Error('old failure')));
    expect(renders.at(-1)).toBe(2);
  });

  it('reloads the same document path for a new project scope', async () => {
    const initial = deferred();
    mocks.invoke.mockReturnValueOnce(initial.promise).mockResolvedValueOnce(inventory(2, 1));
    await mount({ path: docPath });
    const next = { root: 'E:/another', generation: 8 };
    await act(async () => projectScopeState.set(next));
    expect(mocks.invoke).toHaveBeenLastCalledWith(CHANNELS.ASSET_LIST, { docPath, expectedScope: next });
    expect(renders.at(-1)).toBe(1);
    await act(async () => initial.resolve(inventory(0, 0)));
    expect(renders.at(-1)).toBe(1);
  });

  it('ignores events from a previous project generation or different root', async () => {
    mocks.invoke.mockResolvedValue(inventory(1, 0));
    await mount({ path: docPath });
    await act(async () => {
      listener?.({ ...changed(docPath), projectGeneration: scope.generation - 1 });
      listener?.({ ...changed(docPath), projectRoot: 'E:/other' });
    });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it('recovers silently missed events during projection reconciliation', async () => {
    mocks.invoke.mockResolvedValueOnce(inventory(0, 0)).mockResolvedValueOnce(inventory(2, 1));
    await mount({ path: docPath });
    await act(async () => reconcileProjections());
    expect(renders.at(-1)).toBe(1);
    await mount({ path: docPath, enabled: false });
    await act(async () => reconcileProjections());
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
  });

  it('does not restart a slow inventory read on every periodic reconciliation', async () => {
    const initial = deferred();
    mocks.invoke.mockReturnValueOnce(initial.promise).mockResolvedValueOnce(inventory(2, 0));
    await mount({ path: docPath });
    await act(async () => { reconcileProjections(); reconcileProjections(); });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    await act(async () => initial.resolve(inventory(1, 0)));
    expect(renders.at(-1)).toBe(1);
    await act(async () => reconcileProjections());
    expect(renders.at(-1)).toBe(2);
  });

  it('retries an unresponsive inventory without accepting its late result', async () => {
    const initial = deferred();
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    mocks.invoke.mockReturnValueOnce(initial.promise).mockResolvedValueOnce(inventory(2, 0));
    await mount({ path: docPath });
    now.mockReturnValue(16_000);
    await act(async () => reconcileProjections());
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
    expect(renders.at(-1)).toBe(2);
    await act(async () => initial.resolve(inventory(0, 0)));
    expect(renders.at(-1)).toBe(2);
  });
});
