import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ArtifactChange } from '@shared/types';
import {
  assetErrorMessage, createAssetFolder, editArtifacts, importAsset, markdownForAsset,
  openArtifactPath, pickArtifactPath, revealArtifactPath,
} from '@renderer/lib/asset-actions';
import { writeClipboardText } from '@renderer/lib/clipboard';
import { openProjectItem, requestOpenProjectItem, revealProjectItem } from '@renderer/lib/shell-actions';
import { projectStore } from '@renderer/stores/project-store';
import { projectScopeState, sameProjectScope } from '@renderer/stores/project-scope-state';
import { documentNavigationStore } from '@renderer/stores/document-navigation-store';
import { editorStore } from '@renderer/stores/editor-store';
import type { AssetSource } from '@renderer/lib/use-asset-count';
import type { AssetRow } from './model';
import type { ActOnRow } from './AssetItem';
import type { AssetBrowser } from './useAssetBrowser';

type Prompt = { kind: 'newFolder' } | { kind: 'run'; row: AssetRow } |
  { kind: 'repair'; row: AssetRow; revision: string; target: string };
type Notice = { message: string; error?: boolean; undo?: string; link?: string; reveal?: AssetRow };
type Current = () => boolean;

export function useAssetActions(docPath: string, source: AssetSource, browser: AssetBrowser, close: () => void) {
  const { t } = useTranslation();
  const { inventory, refresh } = source;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const epoch = useRef(0);
  const locked = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const folder = browser.tab === 'resources' && browser.folder
    ? [browser.folder.name, browser.folder.childPath].filter(Boolean).join('/') : '';

  useEffect(() => {
    epoch.current++;
    return () => { epoch.current++; };
  }, []);
  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = window.setTimeout(() => setNotice(null), notice.undo || notice.link ? 9000 : 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // A picker or File.arrayBuffer() can outlive the entire dialog and its project.
  const run = (task: (current: Current) => Promise<void>) => {
    if (locked.current) return;
    const scope = projectScopeState.get();
    const token = epoch.current;
    const current = () => token === epoch.current && sameProjectScope(scope, projectScopeState.get());
    if (!current()) return;
    locked.current = true;
    setBusy(true);
    setNotice(null);
    void task(current).catch(error => {
      if (current()) setNotice({ error: true, message: assetErrorMessage(error) });
    }).finally(() => {
      if (current()) {
        locked.current = false;
        setBusy(false);
      }
    });
  };

  const commit = async (change: ArtifactChange, current: Current, revision = inventory?.revision) => {
    if (!current() || !revision) return;
    const result = await editArtifacts({ docPath, change, revision });
    if (!current()) return;
    const key = !result.changed ? 'duplicate' :
      ({ register: 'added', remove: 'removed', replace: 'repaired', undo: 'undone' } as const)[change.kind];
    setPrompt(null);
    setNotice({ message: t(`assets.${key}`, { count: result.changed }),
      ...(result.undoToken && { undo: result.undoToken }) });
    browser.reset();
    await refresh();
  };
  const edit = (change: ArtifactChange) => run(current => commit(change, current));
  const register = (kind: 'directory' | 'file') => run(async current => {
    const path = await pickArtifactPath(kind);
    if (current() && path) await commit({ kind: 'register', paths: [path] }, current);
  });
  const replace = (kind: 'directory' | 'file') => run(async current => {
    if (prompt?.kind !== 'repair') return;
    const target = await pickArtifactPath(kind, true);
    if (current() && target) setPrompt({ ...prompt, target });
  });
  const copy = (text: string) => run(async current => {
    const ok = await writeClipboardText(text);
    if (current()) setNotice({ message: ok ? t('assets.copied') : t('assets.copyFailed'), error: !ok });
  });
  const importFiles = (files: File[]) => run(async current => {
    if (!files.length) return;
    let count = 0;
    let link = '';
    try {
      for (const file of files) {
        if (!current()) return;
        const result = await importAsset(docPath, file, current, folder);
        count++;
        if (files.length === 1) link = markdownForAsset(result, docPath);
      }
      if (current()) setNotice({ message: t('assets.imported', { count }), ...(link && { link }) });
    } catch (error) {
      if (current()) setNotice({ error: true, message: t('assets.partial', { count, name: files[count]?.name }) + ' ' + assetErrorMessage(error) });
    } finally {
      if (current() && count) {
        browser.update({ query: '' }, 'resources');
        await refresh();
      }
    }
  });
  const create = (name: string, importing: boolean) => run(async current => {
    const created = await createAssetFolder(docPath, name, importing, folder);
    if (!current() || !created) return;
    setPrompt(null);
    setNotice({ message: importing ? t('assets.imported', { count: 1 }) : t('assets.created') });
    browser.update({ query: '' }, 'resources');
    await refresh();
  });

  const reveal = async (row: AssetRow) => {
    const { entry, request } = row;
    if (entry.origin === 'resource' && entry.projectPath) {
      await revealProjectItem(entry.projectPath);
    } else {
      await revealArtifactPath(docPath, request.targetPath, request.childPath);
    }
  };
  const openDefault = async (row: AssetRow, current: Current) => {
    const { entry, request } = row;
    if (!entry.exists) return;
    const ready = await editorStore.flushBeforeSwitch('before-external-action');
    if (!current()) return;
    if (!ready) throw new Error(t('assets.saveFirst'));
    try {
      if (entry.origin === 'resource' && entry.projectPath) {
        await requestOpenProjectItem(entry.projectPath);
      } else {
        await openArtifactPath(docPath, request.targetPath, request.childPath);
      }
      if (current() && row.executable) setPrompt(null);
    } catch (error) {
      if (!current()) return;
      const reason = assetErrorMessage(error).replace(/^\[(?:artifact:open|shell:open-path)\]\s*/, '');
      setNotice({ error: true, message: t('assets.openFailed', { name: row.title, reason }), reveal: row });
    }
  };
  const jump = (offset: number) => run(async current => {
    const session = editorStore.get();
    if (!session || session.path !== docPath || session.dirty || session.conflict) throw new Error(t('assets.changed'));
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(session.baselineRaw));
    if (!current()) return;
    const revision = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
    if (inventory?.sourceRevision !== revision || editorStore.get() !== session) throw new Error(t('assets.changed'));
    if (session.mode !== 'source' || session.htmlPreview) editorStore.toggleMode('fragment');
    const sourceSession = editorStore.get();
    if (sourceSession?.path !== docPath || sourceSession.mode !== 'source' || sourceSession.htmlPreview) {
      throw new Error(t('assets.changed'));
    }
    close();
    documentNavigationStore.jumpToSource(docPath, sourceSession.generation, offset);
  });

  const act: ActOnRow = (row, action, offset) => {
    const { entry, registration } = row;
    switch (action) {
      case 'enter': browser.enter(row); break;
      case 'preview':
        if (notice?.error) setNotice(null);
        browser.setPreview(row.id);
        break;
      case 'reveal': run(() => reveal(row)); break;
      case 'open':
        if (busy || !entry.exists) break;
        if (row.executable) {
          setNotice(null);
          setPrompt({ kind: 'run', row });
        } else run(current => openDefault(row, current));
        break;
      case 'view':
        if (entry.projectPath) run(async current => {
          if (await projectStore.selectDoc(entry.projectPath!) && current()) close();
        });
        break;
      case 'copyPath': copy(entry.absolutePath ?? entry.path); break;
      case 'copyLink':
        if (entry.markdownUrl) copy(markdownForAsset({
          name: entry.name, kind: row.image ? 'image' : 'attachment', markdownUrl: entry.markdownUrl,
        }, docPath));
        break;
      case 'jump': if (offset !== undefined) jump(offset); break;
      case 'select': browser.select(row, false); break;
      case 'register': edit({ kind: 'register', paths: [entry.absolutePath ?? entry.path] }); break;
      case 'remove': if (registration) edit({ kind: 'remove', paths: [registration] }); break;
      case 'repair':
        if (registration && inventory) setPrompt({ kind: 'repair', row, revision: inventory.revision, target: '' });
        break;
      case 'unavailable': break;
    }
  };

  const confirm = (name: string) => {
    if (prompt?.kind === 'newFolder') create(name, false);
    if (prompt?.kind === 'run') run(current => openDefault(prompt.row, current));
    if (prompt?.kind === 'repair' && prompt.target) run(current => commit({
      kind: 'replace', path: prompt.row.registration!, targetPath: prompt.target,
    }, current, prompt.revision));
  };
  return {
    input, busy, notice, setNotice, prompt, setPrompt, act, register, replace, confirm, copy, edit, importFiles,
    importFolder: () => create('', true),
    openDirectory: () => {
      if (inventory?.directoryExists) run(() => openProjectItem([inventory.directoryPath, folder].filter(Boolean).join('/')));
    },
  };
}

export type AssetActions = ReturnType<typeof useAssetActions>;
