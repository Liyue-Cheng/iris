/**
 * Crepe (Milkdown) WYSIWYG body editor. Receives the BODY ONLY — the
 * frontmatter never enters this component (typed header owns it).
 *
 * Lifecycle: one Crepe instance per (path, generation); generation bumps
 * force a clean remount (external reload, mode handover). Right after
 * create() the serialization baseline is captured so "Crepe normalized the
 * markdown on load" is never mistaken for a user edit (editor-store compares
 * against this baseline, and unchanged bodies save as original bytes).
 *
 * AI feature stays off — Iris is a dumb shell; intelligence lives in the
 * user's own agent CLIs (software-definition.md 哑壳).
 *
 * The parent DocView owns the shared edit context menu. This component
 * exposes focus and drop operations through one editor adapter so menu
 * actions return to the preserved ProseMirror selection.
 */
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Crepe } from '@milkdown/crepe';
import { editorViewCtx } from '@milkdown/kit/core';
import { linkPreviewTooltip } from '@milkdown/kit/component/link-tooltip';
import { Plugin, Selection, TextSelection } from '@milkdown/kit/prose/state';
import { $prose } from '@milkdown/kit/utils';
import { languages } from '@codemirror/language-data';
import { rosePineCodeMirror } from '@renderer/styles/codemirror-theme';
import { editorStore } from '@renderer/stores/editor-store';
import { mountCrepeSerially, type CrepeLifecycle } from '@renderer/lib/crepe-lifecycle';
import { useSettings } from '@renderer/stores/settings-store';
import { markImageLoadFailure, resolveMarkdownImage } from '@renderer/lib/markdown-media';
import { renderMermaidPreview } from '@renderer/lib/mermaid-preview';
import { importAsset } from '@renderer/lib/asset-actions';
import { resolveMarkdownLink, scrollToFragment } from '@renderer/lib/markdown-navigation';
import { documentNavigationStore } from '@renderer/stores/document-navigation-store';
import { projectStore } from '@renderer/stores/project-store';
import { projectScopeState, sameProjectScope } from '@renderer/stores/project-scope-state';
import { openExternalUrl } from '@renderer/lib/shell-actions';
import { attachScrollMemory, type ScrollMemoryHandle } from '@renderer/lib/scroll-memory';
import { proseReadingAdapter } from '@renderer/lib/reading-adapters';
import {
  attachCodeBlockCopyFeedback,
  stableCodeBlockView,
} from '@renderer/lib/stable-code-block';
import { safeHtmlDecorations, safeHtmlView } from '@renderer/lib/safe-html';
import {
  resolveDropFallback,
  type EditorAdapter,
  type EditorDropPoint,
} from '@renderer/lib/doc-drag';
import type { EditorView } from '@milkdown/kit/prose/view';

import '@milkdown/crepe/theme/common/style.css';
import '@milkdown/crepe/theme/frame.css';

/** Put the selection where a dropped path should go. Points outside the
 *  editable box (side gutters, blank space under a short doc) fall back
 *  instead of failing — see resolveDropFallback. */
function placeDropSelection(view: EditorView, point: EditorDropPoint): boolean {
  const at = (p: EditorDropPoint): number | null =>
    view.posAtCoords({ left: p.x, top: p.y })?.pos ?? null;

  let pos = at(point);
  if (pos === null) {
    const fallback = resolveDropFallback(point, view.dom.getBoundingClientRect());
    if (fallback.kind !== 'point') return placeInEdgeParagraph(view, fallback.kind);
    pos = at(fallback.point);
  }
  if (pos === null) return false;
  view.dispatch(
    view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos))),
  );
  return true;
}

/** Select an empty paragraph at the document start/end, creating one unless
 *  the edge block already is one, so the paste lands as its own paragraph. */
function placeInEdgeParagraph(view: EditorView, edge: 'start' | 'end'): boolean {
  const { doc, schema } = view.state;
  const edgeNode = edge === 'start' ? doc.firstChild : doc.lastChild;
  const tr = view.state.tr;
  if (edgeNode?.type.name === 'paragraph' && edgeNode.content.size === 0) {
    tr.setSelection(edge === 'start' ? Selection.atStart(doc) : Selection.atEnd(doc));
  } else {
    const paragraph = schema.nodes['paragraph'];
    if (!paragraph) return false;
    const insertAt = edge === 'start' ? 0 : doc.content.size;
    tr.insert(insertAt, paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, insertAt + 1));
  }
  view.dispatch(tr);
  return true;
}

export function CrepeEditor({
  path,
  generation,
  body,
  onEditorAdapterChange,
}: {
  path: string;
  generation: number;
  body: string;
  onEditorAdapterChange: (adapter: EditorAdapter | null) => void;
}): JSX.Element {
  const { t, i18n } = useTranslation();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const settings = useSettings();
  const blockEdit = settings?.behavior.editorBlockEdit ?? false;
  const bodyAlign = settings?.behavior.editorBodyAlign ?? 'center';

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;

    let stopped = false;
    let ready = false;
    let userControlled = false;
    let hydrationFrame: number | null = null;
    let bodyTimer: number | undefined;
    let finishHydration: (() => void) | null = null;
    let flushBody: (() => void) | null = null;
    let unregisterFlush: (() => void) | undefined;
    let scrollMemory: ScrollMemoryHandle | null = null;
    const scope = projectScopeState.get();
    const isCurrent = (): boolean => {
      const session = editorStore.get();
      return session?.path === path && session.generation === generation &&
        sameProjectScope(scope, projectScopeState.get());
    };
    if (!scope || !isCurrent()) return;
    const activeFragment = () => {
      const target = documentNavigationStore.get();
      return target?.path === path && target.generation === generation ? target : null;
    };
    const hasFragment = () => documentNavigationStore.getPending(path) || activeFragment() !== null;
    const cancelFragment = (): void => {
      if (hasFragment()) documentNavigationStore.clear();
    };
    const followFragment = (): void => {
      if (stopped || !ready || !hasFragment()) return;
      scrollMemory?.override();
      const target = activeFragment();
      if (target) {
        scrollToFragment(el, target.fragment);
        documentNavigationStore.consume(target);
        scrollMemory?.capture();
      }
    };
    const unsubscribeNavigation = documentNavigationStore.subscribe(followFragment);
    // If editing starts before the scheduled baseline, finish it before the
    // input changes the document. A gesture during creation owns the viewport.
    const takeEarlyControl = (): void => {
      userControlled = true;
      cancelFragment();
      finishHydration?.();
    };
    const earlyInputs = ['wheel', 'pointerdown', 'touchstart', 'keydown', 'beforeinput', 'compositionstart'] as const;
    for (const event of earlyInputs) {
      el.addEventListener(event, takeEarlyControl, { capture: true, passive: true });
    }
    const removeEarlyInputs = () => {
      for (const event of earlyInputs) el.removeEventListener(event, takeEarlyControl, true);
    };
    const detachCopyFeedback = attachCodeBlockCopyFeedback(el);
    const handleLinkClick = (event: MouseEvent): void => {
      const origin = event.target;
      if (!(origin instanceof Element)) return;
      const link = origin.closest<HTMLAnchorElement>('a[href]');
      if (!link || !el.contains(link)) return;
      event.preventDefault();
      event.stopPropagation();
      const target = resolveMarkdownLink(path, link.getAttribute('href') ?? '');
      if (target.kind === 'external') {
        void openExternalUrl(target.url).catch(() => undefined);
      } else if (target.kind === 'document' && target.fragment) {
        void projectStore
          .navigateDoc({ path: target.path, fragment: target.fragment })
          .catch(() => undefined);
      } else if (target.kind === 'document') {
        void projectStore.selectDoc(target.path).catch(() => undefined);
      }
    };
    el.addEventListener('click', handleLinkClick);
    const crepe = new Crepe({
      root: el,
      defaultValue: body,
      features: {
        [Crepe.Feature.AI]: false,
        [Crepe.Feature.Latex]: true,
        [Crepe.Feature.BlockEdit]: blockEdit,
      },
      featureConfigs: {
        // Wire CodeMirror's language parsers (without this the feature loads
        // no grammar → code blocks render as monochrome text) and overlay the
        // Rose Pine highlight. `extensions` is appended after basicSetup, so it
        // wins over CodeMirror's light defaultHighlightStyle.
        [Crepe.Feature.CodeMirror]: {
          languages,
          extensions: [rosePineCodeMirror],
          copyText: t('common.copy'),
          renderPreview: renderMermaidPreview,
          previewOnlyByDefault: true,
          previewLabel: t('editor.preview'),
          previewLoading: t('editor.rendering'),
        },
        [Crepe.Feature.ImageBlock]: {
          onUpload: async (file) => (await importAsset(path, file)).markdownUrl,
          proxyDomURL: (source) => resolveMarkdownImage(path, source),
          onImageLoadError: markImageLoadFailure,
          inlineUploadButton: t('editor.upload'),
          blockUploadButton: t('editor.uploadImage'),
          inlineUploadPlaceholderText: t('editor.pasteLink'),
          blockUploadPlaceholderText: t('editor.pasteLink'),
        },
      },
    });
    // Iris owns link activation directly. Keep Milkdown's selection-based
    // link editing feature, but remove its separate hover preview/open surface.
    crepe.editor.config((ctx) => {
      ctx.set(linkPreviewTooltip.key, {});
    });
    crepe.editor.use(stableCodeBlockView);
    crepe.editor.use(safeHtmlView).use(safeHtmlDecorations);
    // Batch serializations for ordinary typing. Save/navigation reads the
    // same snapshot immediately. An undo within this interval can return to
    // the last debounced model after an intermediate model was saved.
    crepe.editor.use($prose(() => new Plugin({
      view: () => ({
        update(view, previous) {
          if (stopped || !ready || previous.doc === view.state.doc) return;
          scrollMemory?.changed();
          window.clearTimeout(bodyTimer);
          bodyTimer = window.setTimeout(() => flushBody?.(), 200);
        },
      }),
    })));

    const lifecycle: CrepeLifecycle = mountCrepeSerially({
      root: el,
      crepe,
      label: `wysiwyg:${path}`,
      onCreated: () => {
        if (stopped || !isCurrent()) return;
        const view = crepe.editor.action((ctx) => ctx.get(editorViewCtx));
        onEditorAdapterChange({
          focus: () => view.focus(),
          insertTextAtPoint: (text, point) => {
            if (!placeDropSelection(view, point)) return false;
            const inserted = view.pasteText(text);
            if (inserted) view.focus();
            return inserted;
          },
        });
        // Crepe plugins may normalize the initial document for a frame after
        // create() resolves. Keep those transactions inside hydration, then
        // establish one stable serialization baseline.
        let frames = 2;
        finishHydration = () => {
          if (stopped || ready || !isCurrent()) return;
          ready = true;
          finishHydration = null;
          if (hydrationFrame !== null) cancelAnimationFrame(hydrationFrame);
          hydrationFrame = null;
          let reported = view.state.doc;
          editorStore.finishBodyHydration(path, generation, crepe.getMarkdown());
          const readPendingBody = (): string | null => {
            if (stopped || reported === view.state.doc) return null;
            const markdown = crepe.getMarkdown();
            reported = view.state.doc;
            return markdown;
          };
          flushBody = () => {
            const markdown = readPendingBody();
            if (markdown !== null) editorStore.setBodyFromEditor(path, generation, markdown);
          };
          unregisterFlush = editorStore.registerBodyFlush(path, generation, readPendingBody);
          scrollMemory = attachScrollMemory({
            root: scope.root, path, mode: 'wysiwyg',
            scroller: el,
            adapter: proseReadingAdapter(view, el),
            navigation: () => hasFragment() ? 'fragment' : 'ordinary',
            onUserInput: cancelFragment,
            userControlled,
          });
          removeEarlyInputs();
          followFragment();
        };
        const settle = (): void => {
          if (stopped) return;
          if (frames > 0) {
            frames -= 1;
            hydrationFrame = requestAnimationFrame(settle);
            return;
          }
          finishHydration?.();
        };
        hydrationFrame = requestAnimationFrame(settle);
      },
    });

    return () => {
      stopped = true;
      onEditorAdapterChange(null);
      if (hydrationFrame !== null) cancelAnimationFrame(hydrationFrame);
      window.clearTimeout(bodyTimer);
      unregisterFlush?.();
      flushBody = null;
      scrollMemory?.stop();
      unsubscribeNavigation();
      removeEarlyInputs();
      detachCopyFeedback();
      el.removeEventListener('click', handleLinkClick);
      lifecycle.stop();
    };
    // Remount only on a different doc, an explicit generation bump, or a
    // BlockEdit toggle (Crepe features are fixed at create time) — NOT on
    // every keystroke's body prop drift. The toggle lives in the settings
    // dialog, which flushes the draft before it opens and blocks typing while
    // open, so this remount never drops unsaved edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, generation, blockEdit, i18n.resolvedLanguage, onEditorAdapterChange]);

  return (
    <div
      ref={rootRef}
      data-body-align={bodyAlign}
      // Radix modals call `hideOthers` (aliased to the boundary-aware shim in
      // electron.vite.config.ts). This attribute keeps their aria-hidden
      // traversal out of the editing surface: CodeMirror's own live region
      // would otherwise pull the whole editor into the keep path and stamp
      // aria-hidden onto ProseMirror's nodes, which ProseMirror reads as
      // document edits and answers by rebuilding every node view.
      data-editor-isolation="crepe"
      className="crepe-host h-full min-w-0 w-full overflow-y-auto"
    />
  );
}
