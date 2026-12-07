/**
 * CodeMirror 6 source mode — the precise-editing escape hatch. Shows the
 * FULL file (frontmatter included) verbatim; saving from this mode writes
 * the buffer bytes unmodified.
 */
import { useEffect, useRef } from 'react';
import { EditorView, basicSetup } from 'codemirror';
import { EditorState, Transaction } from '@codemirror/state';
import { markdown } from '@codemirror/lang-markdown';
import { html } from '@codemirror/lang-html';
import { docFormatOf } from '@shared/html-doc';
import { rosePineCodeMirror } from '@renderer/styles/codemirror-theme';
import { editorStore } from '@renderer/stores/editor-store';
import { projectScopeState } from '@renderer/stores/project-scope-state';
import { documentNavigationStore } from '@renderer/stores/document-navigation-store';
import { attachScrollMemory, type ScrollMemoryHandle } from '@renderer/lib/scroll-memory';
import { sourceReadingAdapter } from '@renderer/lib/reading-adapters';
import type { EditorAdapter } from '@renderer/lib/doc-drag';

export function SourceEditor({
  path,
  generation,
  text,
  onEditorAdapterChange,
}: {
  path: string;
  generation: number;
  text: string;
  onEditorAdapterChange: (adapter: EditorAdapter | null) => void;
}): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    const root = projectScopeState.get()?.root;
    const session = editorStore.get();
    if (!host || !root || session?.path !== path || session.generation !== generation) return;

    let scrollMemory: ScrollMemoryHandle | undefined;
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
    const activeFragment = () => {
      const target = documentNavigationStore.get();
      return target?.path === path && target.generation === generation ? target : null;
    };
    const hasFragment = () => documentNavigationStore.getPending(path) || activeFragment() !== null;
    scrollMemory = attachScrollMemory({
      root, path, mode: 'source',
      scroller: view.scrollDOM,
      adapter: sourceReadingAdapter(view),
      navigation: () => hasFragment() ? 'fragment' : 'ordinary',
      onUserInput: () => {
        if (hasFragment()) documentNavigationStore.clear();
      },
    });
    // An unavailable rich view (for example malformed frontmatter) has no
    // heading target. Keep a live source view in place, or a fresh one at top.
    const consumeFragment = (): void => {
      if (!hasFragment()) return;
      scrollMemory?.override();
      const target = activeFragment();
      if (target) {
        documentNavigationStore.consume(target);
        scrollMemory?.capture();
      }
    };
    const unsubscribe = documentNavigationStore.subscribe(consumeFragment);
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

    return () => {
      onEditorAdapterChange(null);
      unsubscribe();
      scrollMemory?.stop();
      view.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, generation, onEditorAdapterChange]);

  return (
    <div
      ref={hostRef}
      // Keep Radix's aria-hidden traversal out of the editing surface — see
      // the matching attribute in CrepeEditor and the shim in
      // src/renderer/lib/aria-hidden-boundary.ts.
      data-editor-isolation="source"
      className="cm-host h-full overflow-hidden"
    />
  );
}
