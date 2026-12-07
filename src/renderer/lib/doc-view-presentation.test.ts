// @vitest-environment jsdom
import { act, createElement, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DocView } from '@renderer/components/doc/DocView';

interface EditorProps {
  generation: number;
  onViewportReady(): void;
  onViewportError(e: unknown): void;
}
const state = vi.hoisted(() => ({
  path: 'A', generation: 1, loading: false, scope: 1, html: false, blockEdit: false, language: 'en',
  editors: new Map<number, EditorProps>(), click: vi.fn(),
}));
function session() {
  return state.loading ? null : { path: state.path, generation: state.generation, mode: 'wysiwyg', htmlPreview: state.html };
}
vi.mock('@renderer/stores/editor-store', () => ({
  useEditorSession: session, editorStore: {
    get: session, save: vi.fn(), prepareForRemount: () => { state.generation++; return true; },
  },
}));
vi.mock('@renderer/stores/project-store', () => ({
  useProject: () => ({
    view: { kind: 'doc', path: state.path }, docLoading: state.loading, docError: null,
    scope: { root: '/project', generation: state.scope },
  }), projectStore: {},
}));
vi.mock('@renderer/stores/settings-store', () => ({
  useSettings: () => ({ behavior: { editorBlockEdit: state.blockEdit } }),
}));
vi.mock('@renderer/components/doc/TypedHeader', () => ({
  TypedHeader: ({ session: doc }: { session: { path: string } }) =>
    createElement('button', { onClick: () => state.click(doc.path) }, doc.path),
}));
vi.mock('@renderer/components/doc/CrepeEditor', () => ({
  CrepeEditor: (props: EditorProps) => {
    useLayoutEffect(() => { state.editors.set(props.generation, props); }, [props]);
    return createElement('div', { 'data-editor': props.generation });
  },
}));
vi.mock('@renderer/components/doc/SourceEditor', () => ({ SourceEditor: () => null }));
vi.mock('@renderer/components/doc/HtmlPreview', () => ({
  HtmlPreview: () => createElement('iframe', { title: 'preview' }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { resolvedLanguage: state.language }, t: (_: string, data?: { error: string }) => data?.error ?? _,
  }),
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.assign(state, { path: 'A', generation: 1, loading: false, scope: 1, html: false, blockEdit: false, language: 'en' });
  state.editors.clear();
  state.click.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

function render(): void {
  act(() => root.render(createElement(DocView)));
}
async function present(generation: number): Promise<void> {
  await act(async () => state.editors.get(generation)!.onViewportReady());
}

it('keeps the same inert old frame through the read and swaps only the latest prepared editor', async () => {
  render();
  await present(1);
  const old = host.querySelector<HTMLElement>('[data-doc-frame="presented"]')!;
  state.path = 'B';
  state.loading = true;
  render();
  expect(old.isConnected && old.inert).toBe(true);
  old.querySelector('button')!.click();
  expect(state.click).not.toHaveBeenCalled();
  state.loading = false;
  state.generation = 2;
  render();
  expect(old.dataset.docFrame).toBe('retained');
  expect(host.querySelector('[data-doc-frame="preparing"] [data-editor="2"]')).not.toBeNull();
  state.path = 'C';
  state.generation = 3;
  render();
  await present(2);
  expect(old.isConnected).toBe(true);
  expect(host.querySelector('[data-editor="2"]')).toBeNull();
  await present(3);
  expect(old.isConnected).toBe(false);
  expect(host.querySelector('[data-doc-frame="presented"] [data-editor="3"]')).not.toBeNull();
  expect(host.querySelectorAll('[data-doc-frame]')).toHaveLength(1);
  host.querySelector('button')!.click();
  expect(state.click).toHaveBeenCalledExactlyOnceWith('C');
});

it.each([{ blockEdit: true }, { language: 'zh' }])('keeps the old editor visible when its constructor options change', async (options) => {
  render();
  await present(1);
  const old = host.querySelector('[data-doc-frame="presented"]')!;
  Object.assign(state, options);
  render();
  expect(state.generation).toBe(2);
  // The mock store exposes the new generation on the next render.
  render();
  expect(old.getAttribute('data-doc-frame')).toBe('retained');
  expect(host.querySelector('[data-doc-frame="preparing"] [data-editor="2"]')).not.toBeNull();
  await present(2);
  expect(old.isConnected).toBe(false);
  expect(host.querySelector('[data-doc-frame="presented"] [data-editor="2"]')).not.toBeNull();
});

it('drops the previous project immediately and replaces a failed editor with its error', async () => {
  render();
  await present(1);
  state.scope++;
  state.generation++;
  render();
  expect(host.querySelector('[data-editor="1"]')).toBeNull();
  await act(async () => state.editors.get(2)!.onViewportError(new Error('could not create editor')));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('could not create editor');
  expect(host.querySelector('[data-doc-frame]')).toBeNull();
});

it('removes an HTML browsing context immediately when a different document starts loading', () => {
  state.html = true;
  render();
  expect(host.querySelector('iframe')).not.toBeNull();
  state.path = 'B';
  state.loading = true;
  render();
  expect(host.querySelector('iframe')).toBeNull();
});
