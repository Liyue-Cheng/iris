/**
 * CodeMirror 6 source mode — the precise-editing escape hatch. Shows the
 * FULL file (frontmatter included) verbatim; saving from this mode writes
 * the buffer bytes unmodified.
 */
import { useLayoutEffect, useRef } from 'react';
import { EditorView, basicSetup } from 'codemirror';
import { EditorState, Transaction } from '@codemirror/state';
import { markdown } from '@codemirror/lang-markdown';
import { html } from '@codemirror/lang-html';
import { docFormatOf } from '@shared/html-doc';
import { rosePineCodeMirror } from '@renderer/styles/codemirror-theme';
import { editorStore } from '@renderer/stores/editor-store';
import { projectScopeState, sameProjectScope } from '@renderer/stores/project-scope-state';
import { documentNavigationStore } from '@renderer/stores/document-navigation-store';
import { attachScrollMemory, type ScrollMemoryHandle } from '@renderer/lib/scroll-memory';
import { sourceReadingAdapter } from '@renderer/lib/reading-adapters';
import type { EditorAdapter } from '@renderer/lib/doc-drag';

export function SourceEditor({
  path,
  generation,
  text,
  onEditorAdapterChange,
  onViewportReady,
  onViewportError,
}: {
  path: string;
  generation: number;
  text: string;
  onEditorAdapterChange: (adapter: EditorAdapter | null) => void;
  onViewportReady?: () => void;
  onViewportError?: (error: unknown) => void;
}): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const host = hostRef.current;
    const scope = projectScopeState.get();
    const session = editorStore.get();
    if (!host || !scope || session?.path !== path || session.generation !== generation ||
        session.mode !== 'source' || session.htmlPreview) return;

    // React may reuse this host for the next generation. Close the gate
    // before paint; opacity preserves layout and coordinate hit testing.
    host.style.opacity = '0';
    let stopped = false;
    const isCurrent = (): boolean => {
      const current = editorStore.get();
      return !stopped && current?.path === path && current.generation === generation &&
        current.mode === 'source' && !current.htmlPreview && sameProjectScope(scope, projectScopeState.get());
    };
    const show = (): void => {
      if (!isCurrent()) return;
      host.style.opacity = '1';
      onViewportReady?.();
    };
    const fail = (error: unknown): void => {
      if (isCurrent()) onViewportError?.(error);
    };
    let scrollMemory: ScrollMemoryHandle | undefined;
    let destroyView: (() => void) | undefined;
    let unsubscribe: (() => void) | undefined;
    try {
      const view = new EditorView({
        parent: host,
        state: EditorState.create({
          doc: text,
          extensions: [
            basicSetup,
            docFormatOf(path) === 'html' ? html() : markdown(),
            // After basicSetup → overrides the light defaultHighlightStyle with
            // Rose Pine (shared with the WYSIWYG code blocks). Also sets the mono
            // font, so only height/fontSize remain editor-specific below.
            rosePineCodeMirror,
            EditorView.lineWrapping,
            EditorView.theme({
              '&': { height: '100%', fontSize: '13px' },
            }),
            EditorView.updateListener.of((update) => {
              if (update.docChanged) {
                editorStore.setSourceText(path, generation, update.state.doc.toString());
                scrollMemory?.changed();
              }
            }),
          ],
        }),
      });
      destroyView = () => view.destroy();
      const activeFragment = () => {
        const target = documentNavigationStore.get();
        return target?.path === path && target.generation === generation ? target : null;
      };
      const hasFragment = () => documentNavigationStore.getPending(path) || activeFragment() !== null;
      scrollMemory = attachScrollMemory({
        root: scope.root, path, mode: 'source',
        scroller: view.scrollDOM,
        adapter: sourceReadingAdapter(view),
        navigation: () => hasFragment() ? 'fragment' : 'ordinary',
        onPositioned: show,
        onPositionError: fail,
        onUserInput: () => {
          if (isCurrent() && hasFragment()) documentNavigationStore.clear();
        },
      });
      // An unavailable rich view (for example malformed frontmatter) has no
      // heading target. Keep a live source view in place, or a fresh one at top.
      let awaitingFragment = false;
      const consumeFragment = (): void => {
        if (!isCurrent()) return;
        if (!hasFragment()) {
          if (awaitingFragment) scrollMemory?.present();
          awaitingFragment = false;
          return;
        }
        awaitingFragment = true;
        scrollMemory?.override();
        const target = activeFragment();
        if (target) {
          awaitingFragment = false;
          documentNavigationStore.consume(target);
          if (target.sourceOffset !== undefined && target.sourceOffset <= view.state.doc.length) {
            view.dispatch({
              selection: { anchor: target.sourceOffset },
              effects: EditorView.scrollIntoView(target.sourceOffset, { y: 'center' }),
            });
            view.focus();
          }
          scrollMemory?.present();
          scrollMemory?.capture();
        }
      };
      unsubscribe = documentNavigationStore.subscribe(consumeFragment);
      consumeFragment();
      onEditorAdapterChange({
        focus: () => view.focus(),
        insertTextAtPoint: (insertedText, point) => {
          const position = view.posAtCoords(point, false);
          if (position === null) return false;
          view.dispatch({
            changes: { from: position, insert: insertedText },
            selection: { anchor: position + insertedText.length },
            annotations: Transaction.userEvent.of('input.drop'),
            scrollIntoView: true,
          });
          view.focus();
          return true;
        },
      });
    } catch (error) {
      fail(error);
    }

    return () => {
      stopped = true;
      onEditorAdapterChange(null);
      unsubscribe?.();
      scrollMemory?.stop();
      destroyView?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, generation, onEditorAdapterChange, onViewportReady, onViewportError]);

  return (
    <div
      ref={hostRef}
      style={{ opacity: 0 }}
      // Keep Radix's aria-hidden traversal out of the editing surface — see
      // the matching attribute in CrepeEditor and the shim in
      // src/renderer/lib/aria-hidden-boundary.ts.
      data-editor-isolation="source"
      className="cm-host h-full overflow-hidden"
    />
  );
}
