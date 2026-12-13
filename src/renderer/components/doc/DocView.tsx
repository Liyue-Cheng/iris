/**
 * Single-doc view (M2): typed header + WYSIWYG body (Crepe) with the
 * CodeMirror source-mode escape hatch. Replaces M1's read-only DocPreview.
 * HTML documents swap the WYSIWYG body for a sandboxed preview of the saved
 * page; their editing surface is the same CodeMirror source mode.
 *
 * Save surfaces: Ctrl+S, window blur, doc switch (project-store flushes),
 * and immediate persist on header field edits.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type SyntheticEvent,
} from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Loader2, TriangleAlert } from 'lucide-react';
import { CHANNELS, type WindowEditAction } from '@shared/protocol';
import { useEditorSession, editorStore, type EditorSession } from '@renderer/stores/editor-store';
import { projectStore, useProject } from '@renderer/stores/project-store';
import { useSettings } from '@renderer/stores/settings-store';
import { Button } from '@renderer/components/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  runAfterContextMenuClose,
} from '@renderer/components/ui/context-menu';
import {
  governEditorPathDrop,
  isEditorPathDrag,
  type EditorAdapter,
} from '@renderer/lib/doc-drag';
import { TypedHeader } from './TypedHeader';
import { CrepeEditor } from './CrepeEditor';
import { SourceEditor } from './SourceEditor';
import { HtmlPreview } from './HtmlPreview';
import { runUserAction } from '@renderer/lib/action-runtime';

export function DocView(): JSX.Element {
  const { t } = useTranslation();
  const session = useEditorSession();
  const { view, docLoading, docError, scope } = useProject();
  const selectedPath =
    view.kind === 'doc'
      ? view.path
      : view.kind === 'collection'
        ? view.selectedPath
        : null;
  const isCollectionDetail = view.kind === 'collection';
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void editorStore.save();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!selectedPath) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {t('editor.selectDocument')}
      </div>
    );
  }
  if (docError) return <DocumentError message={docError} />;
  const incoming = !docLoading && session?.path === selectedPath ? session : null;
  // An HTML preview has its own script and frame lifetime. Remove it as soon
  // as the user leaves, including when its replacement is still being read.
  if (incoming?.htmlPreview) {
    return <DocumentFrame key={incoming.generation} session={incoming} isCollectionDetail={isCollectionDetail} phase="presented" />;
  }
  return <DocumentStage key={scope?.generation} incoming={incoming} isCollectionDetail={isCollectionDetail} />;
}

function DocumentError({ message }: { message: string }): JSX.Element {
  const { t } = useTranslation();
  return (
    <div role="alert" className="flex h-full items-center justify-center text-xs text-destructive">
      {t('editor.readFailed', { error: message })}
    </div>
  );
}

type FramePhase = 'retained' | 'preparing' | 'presented';
type SettleViewport = (generation: number, error: string | null) => void;

/** Keep the last painted frame while IPC and layout prepare its replacement.
 * Both frames have the same final geometry. Only the presented one takes input. */
function DocumentStage({ incoming, isCollectionDetail }: {
  incoming: EditorSession | null;
  isCollectionDetail: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const lastShown = useRef<EditorSession | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const [result, setResult] = useState<{ generation: number; error: string | null } | null>(null);
  const settled = incoming !== null && incoming.generation === result?.generation;
  const shown = settled ? incoming : lastShown.current;

  const settleViewport = useCallback<SettleViewport>((generation, error) => {
    // A synchronous editor constructor can report from a React layout effect.
    // Cross that stack, then commit the reveal before the browser can paint.
    queueMicrotask(() => {
      if (!host.current?.isConnected || editorStore.get()?.generation !== generation) return;
      flushSync(() => setResult({ generation, error }));
    });
  }, []);

  useLayoutEffect(() => {
    if (settled) lastShown.current = result?.error === null ? incoming : null;
  }, [incoming, result, settled]);

  if (settled && result?.error != null) return <DocumentError message={result.error} />;
  const frames = [];
  if (shown) {
    frames.push(
      <DocumentFrame key={shown.generation} session={shown} isCollectionDetail={isCollectionDetail}
        phase={settled ? 'presented' : 'retained'} onSettle={settleViewport} />,
    );
  }
  if (incoming && !settled) {
    frames.push(
      <DocumentFrame key={incoming.generation} session={incoming} isCollectionDetail={isCollectionDetail}
        phase="preparing" onSettle={settleViewport} />,
    );
  }
  return (
    <div ref={host} className="relative h-full min-h-0 overflow-hidden" aria-busy={!settled}>
      {frames}
      {!settled && (
        <div role="status" aria-label={t('common.loading')}
          className="doc-loading-progress pointer-events-none absolute inset-x-0 top-0 flex justify-center p-2">
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        </div>
      )}
    </div>
  );
}

function DocumentFrame({ session, isCollectionDetail, phase, onSettle }: {
  session: EditorSession;
  isCollectionDetail: boolean;
  phase: FramePhase;
  onSettle?: SettleViewport;
}): JSX.Element {
  const { t, i18n } = useTranslation();
  const settings = useSettings();
  const blockEdit = settings?.behavior.editorBlockEdit ?? false;
  const language = i18n.resolvedLanguage;
  const mountedConfig = useRef({ blockEdit, language });
  const { generation } = session;
  const frameRef = useRef<HTMLDivElement>(null);
  const onViewportReady = useCallback(() => onSettle?.(generation, null), [generation, onSettle]);
  const onViewportError = useCallback((error: unknown) => {
    onSettle?.(generation, error instanceof Error ? error.message : String(error));
  }, [generation, onSettle]);
  const interactive = phase === 'presented';
  const isCurrent = useCallback(
    () => frameRef.current?.inert === false && editorStore.get()?.generation === generation,
    [generation],
  );
  useLayoutEffect(() => {
    if (frameRef.current) frameRef.current.inert = !interactive;
  }, [interactive]);
  useLayoutEffect(() => {
    // These options are read by the Crepe constructor. Keep this instance
    // visible and flush its draft before preparing the new configuration.
    if (!interactive || session.mode !== 'wysiwyg' || session.htmlPreview || !isCurrent()) return;
    const config = mountedConfig.current;
    if (config.blockEdit !== blockEdit || config.language !== language) {
      editorStore.prepareForRemount();
    }
  }, [blockEdit, language, interactive, isCurrent, session.mode, session.htmlPreview]);
  const blockInactive = (event: SyntheticEvent): void => {
    // React portals for menus and dialogs do not inherit DOM inert.
    if (!isCurrent()) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const conflictPolicy = settings?.behavior.editorConflictPolicy ?? 'ask';
  const editorAdapterRef = useRef<EditorAdapter | null>(null);
  const [dropError, setDropError] = useState<{ kind: 'path' | 'insert' } | null>(null);

  const handleEditorAdapterChange = useCallback((adapter: EditorAdapter | null): void => {
    editorAdapterRef.current = adapter;
  }, []);

  const handleEditAction = useCallback((action: WindowEditAction): void => {
    const adapter = editorAdapterRef.current;
    if (!adapter || !isCurrent()) return;
    runAfterContextMenuClose(
      () => { if (isCurrent()) adapter.focus(); },
      () => {
        if (!isCurrent()) return;
        void runUserAction(
          {
            title: t('errors.editActionFailed'),
            dedupeKey: `window:edit:${action}`,
          },
          () => window.api.invoke(CHANNELS.WINDOW_EDIT_ACTION, { action }),
        );
      },
    );
  }, [t, isCurrent]);

  const handlePathDragOver = useCallback((event: ReactDragEvent<HTMLDivElement>): void => {
    if (!isCurrent() || !isEditorPathDrag(event.dataTransfer)) return;
    event.preventDefault();
    // Only advertise a drop target when an editor can actually take it.
    event.dataTransfer.dropEffect = editorAdapterRef.current ? 'copy' : 'none';
  }, [isCurrent]);

  const handlePathDrop = useCallback((event: ReactDragEvent<HTMLDivElement>): void => {
    if (!isCurrent()) return;
    const result = governEditorPathDrop(
      event,
      window.api.getPathForFile,
      editorAdapterRef.current,
    );
    if (result === 'ignored' || result === 'no-editor' || result === 'inserted') {
      if (result === 'inserted') setDropError(null);
      return;
    }
    if (result === 'path-unavailable') {
      setDropError({ kind: 'path' });
      return;
    }
    setDropError({ kind: 'insert' });
  }, [isCurrent]);

  useEffect(() => {
    if (!dropError) return;
    const timer = window.setTimeout(() => setDropError(null), 4000);
    return () => window.clearTimeout(timer);
  }, [dropError]);

  return (
    <div
      ref={frameRef}
      className="doc-view flex h-full min-h-0 min-w-0 flex-col overflow-hidden"
      data-doc-frame={phase}
      data-pane-layout={isCollectionDetail ? 'fluid' : 'reading'}
      aria-hidden={!interactive || undefined}
      onBlurCapture={blockInactive}
      onClickCapture={blockInactive}
      onKeyDownCapture={blockInactive}
      onPointerDownCapture={blockInactive}
    >
      <TypedHeader
        session={session}
        interactive={interactive}
        fluid={isCollectionDetail}
        {...(isCollectionDetail
          ? { onOpenInDefaultView: () => void projectStore.openCollectionDocInDefaultView() }
          : {})}
      />
      {session.conflict && (session.movedDraft || conflictPolicy === 'ask') && (
        <div className="flex shrink-0 items-center gap-2 border-y border-rp-gold/35 bg-rp-gold/10 px-4 py-2 text-xs">
          <TriangleAlert className="size-4 shrink-0 text-[var(--rp-gold)]" />
          <span className="min-w-0 flex-1">
            {t(session.movedDraft ? 'editor.movedDraftChanged' : 'editor.diskChanged')}
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 shrink-0"
            onClick={() => editorStore.reloadConflict()}
          >
            {t('editor.reloadExternal')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-7 shrink-0"
            disabled={session.saving}
            onClick={() => void editorStore.overwriteConflict()}
          >
            {t('editor.keepLocal')}
          </Button>
        </div>
      )}
      {dropError && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 border-y border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          <TriangleAlert className="size-4 shrink-0" />
          <span>
            {dropError.kind === 'path'
              ? t('editor.fileDropPathFailed')
              : t('editor.fileDropInsertFailed')}
          </span>
        </div>
      )}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className="min-h-0 min-w-0 flex-1 overflow-hidden"
            onDragEnterCapture={handlePathDragOver}
            onDragOverCapture={handlePathDragOver}
            onDropCapture={handlePathDrop}
            onBlur={(event) => {
              const next = event.relatedTarget;
              if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
                editorStore.handleEditorBlur();
              }
            }}
          >
            {session.htmlPreview ? (
              <HtmlPreview path={session.path} savedText={session.baselineRaw} />
            ) : session.mode === 'wysiwyg' ? (
              <CrepeEditor
                onViewportReady={onViewportReady}
                onViewportError={onViewportError}
                path={session.path}
                generation={session.generation}
                body={session.originalBody}
                onEditorAdapterChange={handleEditorAdapterChange}
              />
            ) : (
              <SourceEditor
                onViewportReady={onViewportReady}
                onViewportError={onViewportError}
                path={session.path}
                generation={session.generation}
                text={session.sourceText}
                onEditorAdapterChange={handleEditorAdapterChange}
              />
            )}
          </div>
        </ContextMenuTrigger>
        {interactive && <ContextMenuContent>
          <ContextMenuItem onClick={() => handleEditAction('cut')}>
            {t('common.cut')}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => handleEditAction('copy')}>
            {t('common.copy')}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => handleEditAction('paste')}>
            {t('common.paste')}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => handleEditAction('selectAll')}>
            {t('common.selectAll')}
          </ContextMenuItem>
        </ContextMenuContent>}
      </ContextMenu>
    </div>
  );
}
