/** Inspect the built-in protocols and separately edit user-owned project instructions. */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, Plus, RefreshCw, Unlink } from 'lucide-react';
import type {
  GuideProtocolId, GuideProtocolState, ProjectPromptStateUi, ProtocolRelease, SoftwareBlockStateUi, SoftwarePromptState,
} from '@shared/types';
import { CHANNELS, EVENTS } from '@shared/protocol';
import { createProjectRequestTracker } from '@renderer/lib/project-request';
import { pipeline } from '@renderer/cpu';
import { useProject } from '@renderer/stores/project-store';
import { projectSettingsStore, useProjectSettings } from '@renderer/stores/project-settings-store';
import { Button } from '@renderer/components/ui/button';
import { confirmDialog } from '@renderer/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu';
import { compatibilityMessage, hasPendingPromptChanges } from '@renderer/lib/prompt-triage';
import { confirmPromptSync } from '@renderer/lib/project-actions';
import { cn } from '@renderer/lib/utils';
import {
  EmptyRow,
  ListRow,
  Notice,
  PanelHeader,
  Placeholder,
  RowAction,
  SettingGroup,
  StatusPill,
  errorText,
  type SetError,
} from './primitives';

const SW_STATE_META: Record<SoftwareBlockStateUi, { labelKey: string; cls: string }> = {
  ok: { labelKey: 'settings.stateOk', cls: 'bg-rp-pine/20 text-[var(--rp-pine)]' },
  outdated: { labelKey: 'settings.stateOutdated', cls: 'bg-rp-gold/20 text-[var(--rp-gold)]' },
  newer: { labelKey: 'settings.stateNewer', cls: 'bg-rp-iris/20 text-[var(--rp-iris)]' },
  mismatch: { labelKey: 'settings.stateMismatch', cls: 'bg-rp-gold/20 text-[var(--rp-gold)]' },
  modified: { labelKey: 'settings.stateModified', cls: 'bg-rp-love/20 text-[var(--rp-love)]' },
  malformed: { labelKey: 'settings.stateMalformed', cls: 'bg-rp-love/20 text-[var(--rp-love)]' },
  missing: { labelKey: 'settings.stateMissing', cls: 'bg-rp-gold/20 text-[var(--rp-gold)]' },
  duplicate: { labelKey: 'settings.stateDuplicate', cls: 'bg-rp-love/20 text-[var(--rp-love)]' },
  'write-failed': { labelKey: 'settings.stateWriteFailed', cls: 'bg-rp-love/20 text-[var(--rp-love)]' },
  'no-entry': { labelKey: 'settings.stateNoEntry', cls: 'bg-muted text-muted-foreground' },
};

const GUIDE_LABELS: Partial<Record<GuideProtocolState['state'], string>> = {
  missing: 'settings.stateNoEntry',
  malformed: 'settings.guideProtocolInvalid',
  mismatch: 'settings.guideProtocolMismatch',
  duplicate: 'settings.guideProtocolDuplicate',
  'write-failed': 'settings.guideProtocolError',
};

const GUIDE_TEXT: Record<GuideProtocolId, { title: string; hint: string }> = {
  settings: { title: 'settings.settingsProtocol', hint: 'settings.settingsProtocolHint' },
  'document-operations': {
    title: 'settings.documentOperationsProtocol',
    hint: 'settings.documentOperationsProtocolHint',
  },
};

const PROJECT_STATE_META: Record<ProjectPromptStateUi, { labelKey: string; cls: string }> = {
  synced: { labelKey: 'settings.projectSynced', cls: 'bg-rp-pine/20 text-[var(--rp-pine)]' },
  conflict: { labelKey: 'settings.projectConflictState', cls: 'bg-rp-love/20 text-[var(--rp-love)]' },
  missing: { labelKey: 'settings.projectUnset', cls: 'bg-muted text-muted-foreground' },
  drifted: { labelKey: 'settings.projectDrifted', cls: 'bg-rp-gold/20 text-[var(--rp-gold)]' },
  partial: { labelKey: 'settings.projectPartial', cls: 'bg-rp-love/20 text-[var(--rp-love)]' },
  'invalid-settings': { labelKey: 'settings.projectInvalid', cls: 'bg-rp-love/20 text-[var(--rp-love)]' },
};

/** Collapsible read-only viewer for one prompt layer's text. */
function PromptViewer({ label, body }: { label: string; body: string | null }): JSX.Element {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const has = body !== null && body.trim() !== '';
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-4 py-3 text-left text-[13px] text-foreground transition-colors hover:bg-muted/50"
      >
        <ChevronRight className={cn('h-4 w-4 text-muted-foreground transition-transform', open && 'rotate-90')} />
        {label}
      </button>
      {open && (
        <div className="px-4 pb-4">
          {has ? (
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border border-subtle bg-muted/30 px-3 py-2 font-mono text-[11px] leading-relaxed text-foreground/90">
              {body}
            </pre>
          ) : (
            <div className="rounded-md border border-subtle px-3 py-2 text-[11px] text-muted-foreground">
              {t('settings.emptyValue')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Keep the diff linear in file size by showing a single replacement hunk. */
function protocolDiff(local: string, standard: string): string {
  const before = local.replace(/\r\n/g, '\n').split('\n');
  const after = standard.split('\n');
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  let end = 0;
  while (end < Math.min(before.length, after.length) - start && before.at(-1 - end) === after.at(-1 - end)) end++;
  return [
    ...before.slice(Math.max(0, start - 1), start).map(line => `  ${line}`),
    ...before.slice(start, before.length - end).map(line => `- ${line}`),
    ...after.slice(start, after.length - end).map(line => `+ ${line}`),
    ...after.slice(after.length - end, after.length - end + 1).map(line => `  ${line}`),
  ].join('\n');
}

function ProtocolDetails({ body, changelog }: { body: string; changelog: readonly ProtocolRelease[] }): JSX.Element {
  const { t, i18n } = useTranslation();
  return (
    <>
      <PromptViewer label={t('settings.guideProtocolBody')} body={body} />
      <PromptViewer
        label={t('settings.promptChangelog')}
        body={changelog.map((release) => `${t('settings.changelogHeading', {
          version: release.version,
          minApp: release.minApp,
        })}\n${i18n.resolvedLanguage?.startsWith('zh') ? release.summary.zh : release.summary.en}`).join('\n\n')}
      />
    </>
  );
}

export function PromptsPanel({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const [requests] = useState(createProjectRequestTracker);
  const { phase, scan, scope } = useProject();
  const { snapshot: projectSettingsSnapshot } = useProjectSettings();
  const projectOpen = phase === 'ready' && (scan?.hasIris ?? false);
  const [state, setState] = useState<SoftwarePromptState | null>(null);
  const [busy, setBusy] = useState(false);
  const [projectDraft, setProjectDraft] = useState('');
  const [projectDraftRevision, setProjectDraftRevision] = useState<string | null>(null);
  const [projectDraftDirty, setProjectDraftDirty] = useState(false);

  const refresh = async (): Promise<void> => {
    if (!scope) return;
    const isCurrent = requests.begin(scope);
    try {
      const next = await window.api.invoke<{ expectedScope: typeof scope }, SoftwarePromptState>(
        CHANNELS.SOFTWARE_PROMPT_STATE,
        { expectedScope: scope },
      );
      if (isCurrent()) setState(next);
    } catch (err) {
      if (isCurrent()) setError(errorText(err));
    }
  };
  useEffect(() => {
    if (projectOpen) void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectOpen, scope]);
  useEffect(() => {
    setState(null);
    setProjectDraftDirty(false);
    setProjectDraftRevision(null);
  }, [scope?.root, scope?.generation]);
  useEffect(() => {
    if (!projectSettingsSnapshot || projectDraftDirty) return;
    setProjectDraft(projectSettingsSnapshot.settings.prompts.project);
    setProjectDraftRevision(projectSettingsSnapshot.revision);
  }, [projectSettingsSnapshot, projectDraftDirty]);
  useEffect(() => {
    if (!projectOpen) return;
    return window.api.on(EVENTS.PROMPT_CHANGED, () => void refresh());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectOpen, scope]);

  const run = async (verb: string, payload: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await pipeline.dispatch(verb, payload);
      await refresh(); // pull both status badges and the now-changed content
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveProjectPrompt = async (): Promise<void> => {
    if (projectDraftRevision === null || projectSettingsSnapshot?.error) return;
    const saved = await run('project-prompt.sync', { text: projectDraft, expectedRevision: projectDraftRevision });
    if (!saved) return;
    const latest = projectSettingsStore.get().snapshot;
    setProjectDraftDirty(false);
    if (latest) {
      setProjectDraft(latest.settings.prompts.project);
      setProjectDraftRevision(latest.revision);
    }
  };

  const removeEntry = async (path: string): Promise<void> => {
    if (!projectSettingsSnapshot || projectDraftDirty) return;
    const confirmed = await confirmDialog({
      title: t('settings.stopSyncTitle'),
      message: t('settings.stopSyncMessage', { path }),
      confirmText: t('settings.stopSync'),
      tone: 'destructive',
    });
    if (!confirmed) return;
    await run('prompt.entry-remove', { path, expectedRevision: projectSettingsSnapshot.revision });
  };

  /** Every prompt write from this panel goes through the same listing confirmation. */
  const syncConfirmed = async (only?: string): Promise<void> => {
    if (!state || !(await confirmPromptSync(state, only))) return;
    if (only !== undefined) await run('software-prompt.sync-entry', { path: only });
    else await run('prompt.sync-all', {});
  };

  const forceOverwrite = async (path: string, disk: number | null): Promise<void> => {
    if (!state) return;
    const confirmed = await confirmDialog({
      title: t('settings.forceOverwriteTitle'),
      message: t('settings.forceOverwriteMessage', { path, disk: disk ?? '?', current: state.software.version }),
      confirmText: t('settings.forceOverwriteConfirm'),
      tone: 'destructive',
    });
    if (!confirmed) return;
    await run('software-prompt.sync-entry', { path, allowDowngrade: true });
  };

  const addEntry = async (path: string): Promise<void> => {
    if (!projectSettingsSnapshot || projectDraftDirty) return;
    await run('prompt.entry-add', { path, expectedRevision: projectSettingsSnapshot.revision });
  };

  const restoreGuide = async (guide: GuideProtocolState): Promise<void> => {
    if (!guide.revision || !scope) return;
    const confirmed = await confirmDialog({
      title: t('settings.guideProtocolRestore'),
      message: t('settings.guideProtocolConfirm', { path: guide.path, version: guide.version }),
      confirmText: t('settings.guideProtocolRestore'),
      tone: 'destructive',
    });
    if (!confirmed) return;
    const ok = await run('guide-protocol.restore', {
      id: guide.id, expectedRevision: guide.revision, expectedScope: scope,
    });
    if (!ok) await refresh();
  };

  const versionPill = state ? (
    <StatusPill className="bg-muted text-muted-foreground">
      {t('settings.promptVersion', { version: state.software.version })}
    </StatusPill>
  ) : undefined;
  const header = (
    <PanelHeader heading={t('settings.prompts')} description={t('settings.promptsIntro')} />
  );

  if (!projectOpen) {
    return (
      <div>
        {header}
        <Placeholder>{t('settings.promptsNeedProject')}</Placeholder>
      </div>
    );
  }

  const projectState = PROJECT_STATE_META[state?.project.state ?? 'missing'];
  const draftStale = projectDraftDirty
    && projectSettingsSnapshot
    && projectDraftRevision !== projectSettingsSnapshot.revision;
  const compat = state ? compatibilityMessage(state) : null;

  return (
    <div>
      {header}
      {compat && <Notice tone="info" heading={t('settings.compatNewerTitle')}>{compat}</Notice>}
      {state?.project.error && <Notice tone="error">{state.project.error}</Notice>}

      <SettingGroup
        title={<span className="inline-flex items-center gap-2">{t('settings.softwareProtocol')} {versionPill}</span>}
        description={t('settings.softwareProtocolHint')}
        action={
          <>
            {(state?.availableEntries.length ?? 0) > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" disabled={busy || projectDraftDirty}>
                    <Plus />
                    {t('settings.addEntry')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {(state?.availableEntries ?? []).map((path) => (
                    <DropdownMenuItem key={path} onClick={() => void addEntry(path)}>
                      {path}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <Button
              size="sm"
              variant="secondary"
              disabled={
                busy ||
                !state ||
                state.project.state === 'conflict' ||
                state.project.state === 'invalid-settings' ||
                !hasPendingPromptChanges(state)
              }
              onClick={() => void syncConfirmed()}
            >
              <RefreshCw />
              {t('settings.resyncAll')}
            </Button>
          </>
        }
      >
        {state === null && <EmptyRow>{t('common.loading')}</EmptyRow>}
        {(state?.entries ?? []).map((softwareEntry) => {
          const projectEntry = state?.project.entries.find((entry) => entry.path === softwareEntry.path);
          const healthy = softwareEntry.state === 'ok' && projectEntry?.state === 'synced';
          return (
            <ListRow
              key={softwareEntry.path}
              heading={<span className="font-mono">{softwareEntry.path}</span>}
              subtitle={softwareEntry.isStandard ? t('settings.requiredEntry') : t('settings.participatingEntry')}
              trailing={
                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  <StatusPill className={SW_STATE_META[softwareEntry.state].cls}>
                    {t('settings.softwareStatus', { status: t(SW_STATE_META[softwareEntry.state].labelKey) })}
                  </StatusPill>
                  {softwareEntry.diskVersion !== null && softwareEntry.state !== 'ok' && (
                    <StatusPill className="bg-muted text-muted-foreground">
                      {softwareEntry.diskVersion === 0
                        ? t('settings.diskVersionLegacy')
                        : t('settings.diskVersion', { version: softwareEntry.diskVersion })}
                    </StatusPill>
                  )}
                  {projectEntry && (
                    <StatusPill
                      className={projectEntry.state === 'synced'
                        ? 'bg-rp-pine/20 text-[var(--rp-pine)]'
                        : 'bg-rp-love/20 text-[var(--rp-love)]'}
                    >
                      {t('settings.projectStatus', { status: t(`settings.projectEntry.${projectEntry.state}`) })}
                    </StatusPill>
                  )}
                  {softwareEntry.state === 'newer' ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 text-destructive"
                      disabled={busy}
                      onClick={() => void forceOverwrite(softwareEntry.path, softwareEntry.diskVersion)}
                    >
                      {t('settings.forceOverwrite')}
                    </Button>
                  ) : !healthy && (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-7"
                      disabled={busy}
                      onClick={() => void syncConfirmed(softwareEntry.path)}
                    >
                      <RefreshCw />
                      {t('settings.resync')}
                    </Button>
                  )}
                  {!softwareEntry.isStandard && (
                    <RowAction
                      danger
                      label={t('settings.stopSync')}
                      disabled={busy || projectDraftDirty}
                      onClick={() => void removeEntry(softwareEntry.path)}
                    >
                      <Unlink />
                    </RowAction>
                  )}
                </div>
              }
            />
          );
        })}
        {state && <ProtocolDetails body={state.softwareText} changelog={state.software.changelog} />}
      </SettingGroup>

      {state?.guideProtocols.map(guide => (
        <SettingGroup
          key={guide.id}
          title={t(GUIDE_TEXT[guide.id].title)}
          description={t(GUIDE_TEXT[guide.id].hint)}
          action={<StatusPill className="bg-muted text-muted-foreground">{t('settings.promptVersion', { version: guide.version })}</StatusPill>}
        >
          <ListRow
            heading={<span className="whitespace-normal break-all font-mono">{guide.path}</span>}
            subtitle={guide.diskVersion !== null && t('settings.diskVersion', { version: guide.diskVersion })}
            trailing={
              <div className="flex flex-wrap items-center justify-end gap-2">
                <StatusPill className={SW_STATE_META[guide.state].cls}>
                  {t(GUIDE_LABELS[guide.state] ?? SW_STATE_META[guide.state].labelKey)}
                </StatusPill>
                {guide.state !== 'ok' && guide.state !== 'newer' && guide.revision && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void restoreGuide(guide).catch(err => setError(errorText(err)))}
                  >
                    <RefreshCw />
                    {t('settings.guideProtocolRestore')}
                  </Button>
                )}
              </div>
            }
          >
            {guide.error && <div role="alert" className="break-words text-xs text-destructive">{guide.error}</div>}
          </ListRow>
          {guide.state !== 'ok' && guide.state !== 'newer' && guide.diskText !== null && (
            <PromptViewer label={t('settings.guideProtocolDiff')} body={protocolDiff(guide.diskText, guide.standardText)} />
          )}
          <ProtocolDetails body={guide.standardText} changelog={guide.changelog} />
        </SettingGroup>
      ))}

      <SettingGroup
        title={t('settings.projectInstructions')}
        description={t('settings.projectHint')}
        action={<StatusPill className={projectState.cls}>{t(projectState.labelKey)}</StatusPill>}
      >
        {state?.project.state === 'conflict' && (
          <div className="space-y-3 bg-rp-love/5 px-4 py-4">
            <p className="text-[13px] font-medium text-[var(--rp-love)]">{t('settings.projectConflict')}</p>
            {state.project.conflicts.map((item) => (
              <div key={item.path}>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <code className="text-xs">{item.path}</code>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setProjectDraft(item.text);
                      setProjectDraftDirty(true);
                    }}
                  >
                    {t('settings.useVersion')}
                  </Button>
                </div>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-subtle bg-muted/30 px-3 py-2 font-mono text-[11px]">
                  {item.text}
                </pre>
              </div>
            ))}
          </div>
        )}
        <textarea
          value={projectDraft}
          aria-label={t('settings.projectInstructions')}
          onChange={(event) => {
            setProjectDraft(event.target.value);
            setProjectDraftDirty(true);
          }}
          placeholder={t('settings.projectPlaceholder')}
          className="block min-h-52 w-full resize-y bg-transparent px-4 py-3 font-mono text-xs leading-relaxed outline-none placeholder:text-muted-foreground"
        />
        {draftStale && (
          <div role="alert" className="flex items-center justify-between gap-3 bg-rp-gold/10 px-4 py-2.5 text-[13px] text-muted-foreground">
            <span>{t('settings.projectDraftStale')}</span>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setProjectDraft(projectSettingsSnapshot.settings.prompts.project);
                setProjectDraftRevision(projectSettingsSnapshot.revision);
                setProjectDraftDirty(false);
              }}
            >
              {t('settings.reloadLatest')}
            </Button>
          </div>
        )}
        <div className="flex items-center justify-end gap-3 bg-muted/30 px-4 py-2.5">
          <span className={cn('mr-auto text-xs', projectDraftDirty ? 'text-[var(--rp-gold)]' : 'text-muted-foreground')}>
            {projectDraftDirty ? t('settings.unsavedChanges') : ''}
          </span>
          <Button
            size="sm"
            disabled={
              busy ||
              !projectDraftDirty ||
              projectDraftRevision === null ||
              !!projectSettingsSnapshot?.error ||
              projectDraftRevision !== projectSettingsSnapshot?.revision
            }
            onClick={() => void saveProjectPrompt()}
          >
            {t('settings.saveSync')}
          </Button>
        </div>
      </SettingGroup>
    </div>
  );
}
