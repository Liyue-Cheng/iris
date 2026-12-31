/**
 * Editing-session coordinator.
 *
 * Pure document transitions live in lib/editor-session.ts. This module owns
 * only runtime orchestration: subscriptions, autosave timers, serialized IPC
 * writes, watcher echo dedup and external-conflict recovery.
 */
import { useSyncExternalStore } from 'react';
import { CHANNELS } from '@shared/protocol';
import type { DocContent, EditorConflictPolicy } from '@shared/types';
import {
  getFrontmatterKey,
  setFrontmatterKey,
  splitFrontmatter,
} from '@shared/markdown-utils';
import { docFormatOf, getHtmlDocField, setHtmlDocField } from '@shared/html-doc';
import { pipeline } from '@renderer/cpu';
import { captureReadingPosition, getSourcePreference, setSourcePreference } from '@renderer/lib/scroll-memory';
import {
  composeEditorDocument,
  advanceBaselineAfterSave,
  createEditorDocument,
  decideEditorSave,
  hydrateWysiwygBody,
  isEditorDocumentDirty,
  toggleEditorMode,
  updateFrontmatterBlock,
  updateSourceText,
  updateWysiwygBody,
  type EditorDocumentState,
  type EditorMode,
} from '@renderer/lib/editor-session';
import { getSettings } from './settings-store';
import { projectScopeState, sameProjectScope } from './project-scope-state';
import { translate } from '@renderer/i18n';

export type { EditorMode };

export interface EditorSession extends EditorDocumentState {
  dirty: boolean;
  saving: boolean;
  saveError: string | null;
  conflict: DocContent | null;
  /** A move may have rewritten relative links. Require a decision before replacing those bytes. */
  movedDraft?: boolean;
  generation: number;
  bodyHydrating: boolean;
  /** HTML documents only: show the sandboxed preview of the SAVED file
   *  instead of the source buffer (the session itself stays in source mode). */
  htmlPreview: boolean;
}

export type SaveTrigger =
  | 'manual'
  | 'body-idle'
  | 'editor-blur'
  | 'checkbox-toggle'
  | 'frontmatter-commit'
  | 'view-switch'
  | 'project-switch'
  | 'before-quit'
  | 'before-external-action';

export type SaveResult =
  | { status: 'noop' }
  | { status: 'saved' }
  | { status: 'blocked'; reason: 'external-conflict' }
  | { status: 'failed'; error: string };

interface SaveSnapshot {
  path: string;
  content: string;
  expectedContent: string | null;
  revision: number;
  bodyCurrent: string | null;
}

const DEFAULT_AUTOSAVE_DELAY_MS = 1500;
const DISK_READ_RETRY_DELAYS_MS = [100, 300, 1_000] as const;
const DISK_READ_TIMEOUT_MS = 30_000;
const TASK_CHECKBOX = /^(\s*(?:[-*+]|\d+\.)\s+)\[[ xX]\]/gm;

let session: EditorSession | null = null;
// Never reuse a generation when A is reopened after B, including across projects.
let nextGeneration = 0;
let diskReadSequence = 0;
let diskReadInFlight: number | null = null;
let bodyReader: { path: string; generation: number; read: () => string | null } | null = null;
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
const subscribers = new Set<() => void>();
const pendingSaves = new Map<string, SaveSnapshot>();
const saveJobs = new Map<string, Promise<void>>();
const inFlightTargets = new Map<string, string>();

function emit(): void {
  subscribers.forEach((cb) => cb());
}

function withDerived(next: EditorSession): EditorSession {
  return { ...next, dirty: isEditorDocumentDirty(next) };
}

function captureMountedPosition(): void {
  const root = projectScopeState.get()?.root;
  if (session && root) captureReadingPosition(root, session.path);
}

function replace(next: EditorSession): void {
  if (session && (session.generation !== next.generation || session.htmlPreview !== next.htmlPreview)) {
    captureMountedPosition();
  }
  session = withDerived(next);
  emit();
}

function patch(update: Partial<EditorSession>): void {
  if (!session) return;
  replace({ ...session, ...update });
}

function replaceDocument(next: EditorDocumentState, update: Partial<EditorSession> = {}): void {
  if (!session) return;
  replace({ ...session, ...next, ...update });
}

function clearAutosave(): void {
  if (autosaveTimer !== null) clearTimeout(autosaveTimer);
  autosaveTimer = null;
}

async function readDiskWithTimeout(readDisk: () => Promise<DocContent>): Promise<DocContent> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      readDisk(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Document refresh timed out')), DISK_READ_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function behavior(): {
  autosave: boolean;
  delayMs: number;
  saveOnBlur: boolean;
  conflictPolicy: EditorConflictPolicy;
} {
  const settings = getSettings()?.behavior;
  return {
    autosave: settings?.editorAutosave ?? true,
    delayMs: settings?.editorAutosaveDelayMs ?? DEFAULT_AUTOSAVE_DELAY_MS,
    saveOnBlur: settings?.editorSaveOnBlur ?? true,
    conflictPolicy: settings?.editorConflictPolicy ?? 'ask',
  };
}

function scheduleAutosave(): void {
  clearAutosave();
  const current = session;
  const settings = behavior();
  if (!current?.dirty || !settings.autosave) return;
  autosaveTimer = setTimeout(() => {
    autosaveTimer = null;
    void editorStore.save('body-idle');
  }, settings.delayMs);
}

function isPureCheckboxToggle(prev: string, next: string): boolean {
  if (prev === next) return false;
  const strip = (value: string): string => value.replace(TASK_CHECKBOX, '$1[ ]');
  return strip(prev) === strip(next);
}

// Milkdown debounces its update notification. Read the active ProseMirror
// document synchronously at boundaries where the store must decide if it is clean.
type BodyFlush = 'unchanged' | 'edit' | 'checkbox' | 'failed';
function flushPendingBody(): BodyFlush {
  if (!session || !bodyReader || session.path !== bodyReader.path ||
      session.generation !== bodyReader.generation || session.bodyHydrating ||
      session.mode !== 'wysiwyg') return 'unchanged';
  try {
    const body = bodyReader.read();
    if (body === null) return 'unchanged';
    const previous = session.bodyCurrent;
    const next = updateWysiwygBody(session, body);
    if (next === session) return 'unchanged';
    replaceDocument(next);
    return previous !== null && isPureCheckboxToggle(previous, body) ? 'checkbox' : 'edit';
  } catch (error) {
    patch({ saveError: error instanceof Error ? error.message : String(error) });
    return 'failed';
  }
}

function scheduleBodySave(change: BodyFlush): void {
  if (change === 'checkbox') void editorStore.save('checkbox-toggle');
  else if (change === 'edit') scheduleAutosave();
}

function isWriteConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('WriteConflict');
}

async function registerWriteConflict(path: string): Promise<boolean> {
  try {
    const content = await readDocFromDisk(path);
    if (session?.path === path) {
      patch({ conflict: content, saveError: null });
    }
    return true;
  } catch (error) {
    if (session?.path === path) {
      patch({ saveError: error instanceof Error ? error.message : String(error) });
    }
    return false;
  }
}

async function drainSaveQueue(path: string): Promise<void> {
  while (true) {
    const snapshot = pendingSaves.get(path);
    if (!snapshot) return;
    pendingSaves.delete(path);
    inFlightTargets.set(path, snapshot.content);

    if (session?.path === path) patch({ saving: true, saveError: null });

    try {
      await pipeline.dispatch('doc.save', {
        path,
        content: snapshot.content,
        expectedContent: snapshot.expectedContent,
      });
      if (session?.path === path) {
        replaceDocument(
          advanceBaselineAfterSave(
            session,
            snapshot.content,
            snapshot.bodyCurrent,
            snapshot.revision,
          ),
          { conflict: null, saveError: null, movedDraft: false },
        );
      }
    } catch (error) {
      if (isWriteConflict(error)) {
        const readable = await registerWriteConflict(path);
        if (readable && session?.path === path && !session.movedDraft && behavior().conflictPolicy === 'overwrite') {
          // A newer revision may have been queued while this write was in
          // flight. Retry that newest snapshot, never the stale one that
          // conflicted, and make the overwrite authorization explicit.
          const queued = pendingSaves.get(path);
          pendingSaves.set(path, {
            ...(queued ?? snapshot),
            expectedContent: null,
          });
          continue;
        }
      } else if (session?.path === path) {
        patch({ saveError: error instanceof Error ? error.message : String(error) });
      }

      pendingSaves.delete(path);
      return;
    } finally {
      if (session?.path === path && !pendingSaves.has(path)) patch({ saving: false });
    }
  }
}

function startSaveJob(path: string): Promise<void> {
  const existing = saveJobs.get(path);
  if (existing) return existing;
  const job = drainSaveQueue(path).finally(() => {
    saveJobs.delete(path);
    inFlightTargets.delete(path);
  });
  saveJobs.set(path, job);
  return job;
}

async function waitForSaveDrain(path: string): Promise<void> {
  while (pendingSaves.has(path) || saveJobs.has(path)) {
    await startSaveJob(path);
  }
}

async function applyFmBlock(fmBlock: string): Promise<void> {
  if (!session) return;
  if (session.headerUnrecognized) {
    // The header never reached a parseable block. Writing a fresh one here
    // would stack a second header above the original bytes; refuse loudly.
    patch({ saveError: translate('editor.frontmatterBroken') });
    return;
  }
  if (session.mode === 'source') {
    const { body } = splitFrontmatter(session.sourceText);
    const next = updateSourceText(session, fmBlock + body);
    if (next === session) return;
    // SourceEditor owns its buffer until generation changes. Replace that
    // buffer after a header edit so a later keystroke cannot restore old fields.
    replaceDocument({ ...next, fmBlock }, { generation: ++nextGeneration });
    await editorStore.save('frontmatter-commit');
    return;
  }
  const next = updateFrontmatterBlock(session, fmBlock);
  if (next === session) return;
  replaceDocument(next);
  await editorStore.save('frontmatter-commit');
}

export const editorStore = {
  get(): EditorSession | null {
    return session;
  },

  /** Capture editor input before a filesystem scan may retire its document. */
  hasUnsavedChanges(path: string): boolean {
    if (session?.path !== path) return false;
    const change = flushPendingBody();
    scheduleBodySave(change);
    return change === 'failed' || session.dirty || session.saving;
  },

  /** The move receipt owns the path, but edits can arrive after the peer
   * handshake. Carry the live buffer and its original CAS baseline together. */
  followMovedDraft(from: string, to: string): boolean {
    if (!session || session.path !== from || flushPendingBody() === 'failed' || !session.dirty) return false;
    clearAutosave();
    pendingSaves.delete(from);
    diskReadSequence++;
    bodyReader = null;
    const draft = composeEditorDocument(session);
    replace({
      ...session, path: to, generation: ++nextGeneration,
      originalBody: session.mode === 'wysiwyg' ? draft.slice(session.fmBlock.length) : session.originalBody,
      bodyCurrent: null, bodyBaseline: null, bodyHydrating: session.mode === 'wysiwyg',
      saving: false, conflict: null, saveError: null, movedDraft: true,
    });
    scheduleAutosave();
    return true;
  },

  registerBodyFlush(path: string, generation: number, read: () => string | null): () => void {
    if (session?.path !== path || session.generation !== generation) return () => {};
    const reader = { path, generation, read };
    bodyReader = reader;
    return () => { if (bodyReader === reader) bodyReader = null; };
  },

  openSession(content: DocContent, options: { fragment?: boolean } = {}): void {
    clearAutosave();
    diskReadSequence++;
    bodyReader = null;
    const samePath = session?.path === content.path;
    const generation = ++nextGeneration;
    const root = projectScopeState.get()?.root;
    const preferSource = root !== undefined && getSourcePreference(root, content.path);
    const html = docFormatOf(content.path) === 'html';
    const document = createEditorDocument(content);
    if (!html && !options.fragment && document.mode === 'wysiwyg') {
      const keepSource = samePath && session && !session.headerUnrecognized
        ? session.mode === 'source' : preferSource;
      if (keepSource) document.mode = 'source';
    }
    replace({
      ...document,
      saving: false,
      saveError: null,
      conflict: null,
      generation,
      bodyHydrating: document.mode === 'wysiwyg',
      // A reload of the same HTML doc keeps the user's current view.
      htmlPreview: html && (samePath && session ? session.htmlPreview : !preferSource),
      dirty: false,
    });
  },

  closeSession(): void {
    clearAutosave();
    diskReadSequence++;
    bodyReader = null;
    captureMountedPosition();
    session = null;
    emit();
  },

  /** Preserve the current WYSIWYG draft when the same document moves to a
   * different layout shell and its Crepe instance must mount again. */
  prepareForRemount(): boolean {
    if (!session || session.mode !== 'wysiwyg') {
      captureMountedPosition();
      return true;
    }
    const change = flushPendingBody();
    if (change === 'failed') return false;
    const currentBody = session.bodyCurrent ?? session.originalBody;
    replace({
      ...session,
      originalBody: currentBody,
      bodyBaseline: null,
      bodyCurrent: null,
      generation: ++nextGeneration,
      bodyHydrating: true,
    });
    scheduleBodySave(change);
    return true;
  },

  /** Crepe initialization is explicitly non-user state. Stale lifecycle
   * callbacks are rejected by path + generation. */
  finishBodyHydration(path: string, generation: number, markdown: string): void {
    if (
      !session ||
      session.path !== path ||
      session.generation !== generation ||
      session.mode !== 'wysiwyg'
    ) {
      return;
    }
    replaceDocument(hydrateWysiwygBody(session, markdown), { bodyHydrating: false });
  },

  setBodyFromEditor(path: string, generation: number, markdown: string): void {
    if (
      !session ||
      session.path !== path ||
      session.generation !== generation ||
      session.bodyHydrating
    ) {
      return;
    }
    const previous = session.bodyCurrent;
    const next = updateWysiwygBody(session, markdown);
    if (next === session) return;
    replaceDocument(next);
    scheduleBodySave(previous !== null && isPureCheckboxToggle(previous, markdown) ? 'checkbox' : 'edit');
  },

  setSourceText(path: string, generation: number, text: string): void {
    if (!session || session.path !== path || session.generation !== generation) return;
    const next = updateSourceText(session, text);
    if (next === session) return;
    replaceDocument(next);
    scheduleAutosave();
  },

  async setFrontmatterField(key: string, value: string): Promise<void> {
    if (!session) return;
    if (docFormatOf(session.path) === 'html') {
      const next = updateSourceText(session, setHtmlDocField(session.sourceText, key, value));
      if (next === session) return;
      // Remount a visible CodeMirror buffer so it shows the head edit instead
      // of reverting it on the next keystroke.
      replaceDocument(next, session.htmlPreview ? {} : { generation: ++nextGeneration });
      await editorStore.save('frontmatter-commit');
      return;
    }
    const fmBlock =
      session.mode === 'source' ? splitFrontmatter(session.sourceText).fmBlock : session.fmBlock;
    await applyFmBlock(setFrontmatterKey(fmBlock, key, value));
  },

  getFrontmatterField(key: string, document = session): string | null {
    if (!document) return null;
    if (docFormatOf(document.path) === 'html') return getHtmlDocField(document.sourceText, key);
    const fmBlock =
      document.mode === 'source' ? splitFrontmatter(document.sourceText).fmBlock : document.fmBlock;
    return getFrontmatterKey(fmBlock, key);
  },

  toggleMode(reason: 'user' | 'fragment' = 'user'): void {
    if (!session) return;
    const root = projectScopeState.get()?.root;
    if (docFormatOf(session.path) === 'html') {
      if (session.htmlPreview) {
          if (root && reason === 'user') setSourcePreference(root, session.path, true);
        patch({ htmlPreview: false });
        return;
      }
      // Keep the editable draft visible until the saved file is current.
      // A failed/conflicted save or navigation must not open a stale preview.
      const { path, generation, revision } = session;
      void editorStore.save('view-switch').then((result) => {
        if (
          (result.status === 'noop' || result.status === 'saved') &&
          session?.path === path && session.generation === generation &&
          session.revision === revision && !session.dirty
        ) {
          if (root) setSourcePreference(root, path, false);
          patch({ htmlPreview: true });
        }
      });
      return;
    }
    const change = flushPendingBody();
    if (change === 'failed') return;
    const next = toggleEditorMode(session);
    // A header the splitter cannot read stays in source mode (the pending
    // autosave stays scheduled — nothing about the buffer changed).
    if (next === session) return;
    if (root && reason === 'user') setSourcePreference(root, session.path, next.mode === 'source');
    clearAutosave();
    replaceDocument(next, {
      generation: ++nextGeneration,
      bodyHydrating: next.mode === 'wysiwyg',
    });
    if (change === 'checkbox') scheduleBodySave(change);
    else scheduleAutosave();
  },

  async save(
    _trigger: SaveTrigger = 'manual',
    options: { forceOverwrite?: boolean } = {},
  ): Promise<SaveResult> {
    clearAutosave();
    if (!session) return { status: 'noop' };
    if (flushPendingBody() === 'failed') return { status: 'failed', error: session.saveError! };

    const current = session;
    const conflictPolicy = current.movedDraft ? 'ask' : behavior().conflictPolicy;
    const decision = decideEditorSave(
      current,
      current.conflict,
      conflictPolicy,
      options.forceOverwrite ?? false,
    );
    if (decision.kind === 'noop') {
      if (current.saveError) patch({ saveError: null });
      return { status: 'noop' };
    }
    if (decision.kind === 'blocked') return { status: 'blocked', reason: decision.reason };

    const expectedContent = options.forceOverwrite || (current.conflict && conflictPolicy === 'overwrite')
      ? (current.movedDraft ? current.conflict?.raw ?? current.baselineRaw : null)
      : (inFlightTargets.get(current.path) ?? current.baselineRaw);
    pendingSaves.set(current.path, {
      path: current.path,
      content: decision.content,
      expectedContent,
      revision: current.revision,
      bodyCurrent: current.mode === 'wysiwyg' ? current.bodyCurrent : null,
    });
    await waitForSaveDrain(current.path);

    const latest = session?.path === current.path ? session : null;
    if (latest?.saveError) return { status: 'failed', error: latest.saveError };
    if (latest?.conflict && (latest.movedDraft || behavior().conflictPolicy === 'ask')) {
      return { status: 'blocked', reason: 'external-conflict' };
    }
    return { status: 'saved' };
  },

  handleEditorBlur(): void {
    if (behavior().saveOnBlur) void this.save('editor-blur');
  },

  async flushBeforeSwitch(trigger: SaveTrigger = 'view-switch'): Promise<boolean> {
    const generation = session?.generation;
    const path = session?.path;
    do {
      const result = await this.save(trigger);
      if (result.status === 'blocked' || result.status === 'failed') return false;
      if (path && result.status === 'noop' && saveJobs.has(path)) await waitForSaveDrain(path);
      if (session?.generation !== generation) return false;
      // The mounted editor stays interactive while a disk write drains.
      if (flushPendingBody() === 'failed') return false;
    } while (session?.dirty);
    return true;
  },

  async flushBeforeProjectSwitch(): Promise<void> {
    if (!(await this.flushBeforeSwitch('project-switch'))) {
      throw new Error(session?.saveError ?? translate(session?.conflict ? 'error.externalConflict' : 'layout.projectChanged'));
    }
  },

  async overwriteConflict(): Promise<SaveResult> {
    return this.save('manual', { forceOverwrite: true });
  },

  reloadConflict(): void {
    if (session?.conflict) this.openSession(session.conflict);
  },

  async handleDiskChange(
    path: string,
    readDisk: () => Promise<DocContent>,
    options: { ifIdle?: boolean } = {},
  ): Promise<void> {
    if (!session || session.path !== path) return;
    // Periodic reconciliation must not supersede a slow, valid read forever.
    if (options.ifIdle && diskReadInFlight === diskReadSequence) return;
    const scope = projectScopeState.get();
    const read = ++diskReadSequence;
    diskReadInFlight = read;
    const isCurrent = (): boolean => read === diskReadSequence && session?.path === path &&
      sameProjectScope(scope, projectScopeState.get());
    let failures = 0;
    try {
      while (isCurrent()) {
        // A save acknowledgement must not clear a newer external conflict.
        // Observe the file only after all local writes have settled.
        if (saveJobs.has(path)) await waitForSaveDrain(path);
        if (!isCurrent() || !session) return;
        const baseline = session.baselineRaw;
        let content: DocContent;
        try {
          content = await readDiskWithTimeout(readDisk);
        } catch {
          const delay = DISK_READ_RETRY_DELAYS_MS[failures++];
          if (!isCurrent() || delay === undefined) return;
          // Atomic replacement and sharing violations can briefly make an
          // otherwise valid document unreadable without another watcher event.
          await new Promise<void>((resolve) => setTimeout(resolve, delay));
          continue;
        }
        if (!isCurrent() || !session || content.path !== path) return;
        // A local write may have started or completed during the read.
        if (saveJobs.has(path) || session.baselineRaw !== baseline) continue;
        if (content.raw === session.baselineRaw) {
          if (session.conflict) {
            patch({ conflict: null });
            scheduleAutosave();
          }
          return;
        }
        const change = flushPendingBody();
        if (change === 'failed') return;
        if (!session.dirty) this.openSession(content);
        else {
          patch({ conflict: content });
          scheduleBodySave(change);
        }
        return;
      }
    } finally {
      if (diskReadInFlight === read) diskReadInFlight = null;
    }
  },
};

export function useEditorSession(): EditorSession | null {
  return useSyncExternalStore(
    (onStoreChange) => {
      subscribers.add(onStoreChange);
      return () => subscribers.delete(onStoreChange);
    },
    () => session,
  );
}

export async function readDocFromDisk(path: string): Promise<DocContent> {
  const scope = projectScopeState.get();
  if (!scope) throw new Error('[doc:read] no active project scope');
  const content = await window.api.invoke<
    { path: string; expectedScope: typeof scope },
    DocContent
  >(CHANNELS.DOC_READ, { path, expectedScope: scope });
  if (!sameProjectScope(scope, projectScopeState.get())) {
    throw new Error('[doc:read] stale project response');
  }
  return content;
}

export function editorConflictPolicy(): EditorConflictPolicy {
  return behavior().conflictPolicy;
}

export function editorComposedText(): string | null {
  return session ? composeEditorDocument(session) : null;
}
