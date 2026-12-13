/** Project settings — project-owned toolbar commands in the project settings file. */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp, Pencil, Plus, ShieldOff, Trash2 } from 'lucide-react';
import { CHANNELS, EVENTS } from '@shared/protocol';
import type { CommandTrustProject, ProjectCommandRepeat, ProjectCommandTerminal, ProjectSettingsSnapshot, ProjectToolbarAction } from '@shared/types';
import { pipeline } from '@renderer/cpu';
import { useProject } from '@renderer/stores/project-store';
import { projectSettingsStore, useProjectSettings } from '@renderer/stores/project-settings-store';
import { projectScopeState } from '@renderer/stores/project-scope-state';
import { Button } from '@renderer/components/ui/button';
import { Input } from '@renderer/components/ui/input';
import {
  LUCIDE_ICON_NAMES,
  LucideDynamicIcon,
  isLucideIconName,
} from '@renderer/components/ui/lucide-dynamic-icon';
import {
  CommitInput,
  EmptyRow,
  Field,
  ListRow,
  Notice,
  PanelHeader,
  Placeholder,
  RowAction,
  Segmented,
  SettingGroup,
  errorText,
  type SetError,
} from './primitives';

function IconNameInput({
  value,
  onCommit,
}: {
  value: string;
  onCommit: (value: string) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setDraft(value);
  }, [focused, value]);
  const matches = useMemo(() => {
    const needle = draft.trim().toLowerCase();
    if (!needle) return LUCIDE_ICON_NAMES.slice(0, 8);
    return LUCIDE_ICON_NAMES.filter((name) => name.includes(needle)).slice(0, 8);
  }, [draft]);

  const commit = (name: string): void => {
    setDraft(name);
    if (name !== value && isLucideIconName(name)) onCommit(name);
  };

  return (
    <div className="relative">
      <div className="flex items-center gap-2">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-subtle">
          <LucideDynamicIcon name={draft} className="h-4 w-4" />
        </span>
        <Input
          value={draft}
          aria-label={t('projectSettings.icon')}
          aria-invalid={draft.length > 0 && !isLucideIconName(draft)}
          placeholder="rocket"
          className="font-mono text-xs"
          onFocus={() => setFocused(true)}
          onChange={(event) => setDraft(event.target.value.toLowerCase())}
          onBlur={() => {
            setFocused(false);
            if (isLucideIconName(draft)) commit(draft);
            else setDraft(value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') {
              setDraft(value);
              event.currentTarget.blur();
            }
          }}
        />
      </div>
      {focused && matches.length > 0 && (
        <div className="absolute left-11 right-0 top-10 z-20 max-h-48 overflow-y-auto rounded-lg border border-subtle bg-popover p-1 shadow-md">
          {matches.map((name) => (
            <button
              key={name}
              type="button"
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                commit(name);
                setFocused(false);
              }}
            >
              <LucideDynamicIcon name={name} className="h-4 w-4" />
              <span>{name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function RunOptions({ terminal, repeat, onChange }: {
  terminal: ProjectCommandTerminal;
  repeat: ProjectCommandRepeat;
  onChange: (terminal: ProjectCommandTerminal, repeat: ProjectCommandRepeat) => void;
}): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="space-y-2.5 text-[13px] sm:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{t('projectSettings.terminal')}</span>
        <Segmented<ProjectCommandTerminal>
          ariaLabel={t('projectSettings.terminal')}
          value={terminal}
          options={[
            { value: 'iris', label: t('projectSettings.irisTerminal') },
            { value: 'system', label: t('projectSettings.systemTerminal') },
          ]}
          onChange={value => { if (terminal !== value) onChange(value, 'new'); }}
        />
      </div>
      {terminal === 'iris' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{t('projectSettings.repeat')}</span>
            <Segmented<ProjectCommandRepeat>
              ariaLabel={t('projectSettings.repeat')}
              value={repeat}
              options={[
                { value: 'new', label: t('projectSettings.openNew') },
                { value: 'restart', label: t('projectSettings.restart') },
              ]}
              onChange={value => { if (repeat !== value) onChange(terminal, value); }}
            />
          </div>
          {repeat === 'restart' && (
            <p className="text-xs leading-relaxed text-muted-foreground">{t('projectSettings.restartHint')}</p>
          )}
        </>
      )}
    </div>
  );
}

/** Machine-level list: projects that still hold remembered commands, open or not. */
function CommandTrustProjects({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const [projects, setProjects] = useState<CommandTrustProject[] | null>();
  useEffect(() => {
    let live = true;
    const load = (): void => {
      void window.api.invoke<undefined, CommandTrustProject[] | null>(CHANNELS.COMMAND_TRUST_LIST, undefined)
        .then((list) => { if (live) setProjects(list); })
        .catch((err: unknown) => { if (live) setError(errorText(err)); });
    };
    load();
    const off = window.api.on(EVENTS.COMMAND_TRUST_CHANGED, load);
    return () => {
      live = false;
      off();
    };
  }, [setError]);
  const forget = (root: string): void => {
    setError(null);
    void window.api.invoke<{ root: string }, CommandTrustProject[]>(CHANNELS.COMMAND_TRUST_CLEAR, { root })
      .then(setProjects)
      .catch((err: unknown) => setError(errorText(err)));
  };
  return (
    <div className="mt-8">
      <PanelHeader heading={t('projectSettings.trustProjects')} description={t('projectSettings.trustProjectsHint')} />
      <SettingGroup>
        {projects?.map((project) => (
          <ListRow
            key={project.root}
            heading={<span className="font-mono text-xs">{project.root}</span>}
            subtitle={t('projectSettings.trustProjectCount', { count: project.count })}
            trailing={
              <RowAction danger label={t('projectSettings.forgetProject', { root: project.root })}
                onClick={() => forget(project.root)}>
                <ShieldOff />
              </RowAction>
            }
          />
        ))}
        {projects === null && <EmptyRow>{t('projectSettings.confirmRememberUnavailable')}</EmptyRow>}
        {projects?.length === 0 && <EmptyRow>{t('projectSettings.trustProjectsEmpty')}</EmptyRow>}
      </SettingGroup>
    </div>
  );
}

export function ProjectPanel({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const { phase, scan } = useProject();
  const { snapshot, loading, error } = useProjectSettings();
  const projectOpen = phase === 'ready' && (scan?.hasIris ?? false);
  const actions = snapshot?.settings.toolbar.actions ?? [];
  const [editing, setEditing] = useState<{ index: number; revision: string } | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newIcon, setNewIcon] = useState('rocket');
  const [newDescription, setNewDescription] = useState('');
  const [newCommand, setNewCommand] = useState('');
  const [newTerminal, setNewTerminal] = useState<ProjectCommandTerminal>('iris');

  const [newRepeat, setNewRepeat] = useState<ProjectCommandRepeat>('new');
  const blocked = !!snapshot?.error || !!snapshot?.diagnostics.length;
  const stale = editing !== null && editing.revision !== snapshot?.revision;

  const writeActions = async (next: ProjectToolbarAction[]): Promise<boolean> => {
    if (!snapshot || blocked) return false;
    setError(null);
    try {
      const saved = await pipeline.dispatch<
        { actions: ProjectToolbarAction[]; expectedRevision: string }, ProjectSettingsSnapshot
      >('project-settings.update-toolbar', {
        actions: next,
        expectedRevision: snapshot.revision,
      });
      setEditing(current => current?.revision === snapshot.revision ? { ...current, revision: saved.revision } : current);
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    }
  };
  const patchAction = (index: number, patch: Partial<ProjectToolbarAction>): void => {
    if (stale) return;
    void writeActions(actions.map((action, i) => {
      if (i !== index) return action;
      const next = { ...action, id: action.id ?? crypto.randomUUID(), ...patch };
      if (next.terminal === 'system') delete next.onRepeat;
      return next;
    }));
  };
  const revoke = (digest?: string): void => {
    const scope = projectScopeState.get();
    if (!scope) return;
    setError(null);
    void window.api.invoke<{ expectedScope: typeof scope; digest?: string }, ProjectSettingsSnapshot>(
      CHANNELS.PROJECT_COMMAND_TRUST_REVOKE, { expectedScope: scope, ...(digest ? { digest } : {}) },
    ).then((next) => projectSettingsStore.handleSnapshot(next, scope))
      .catch((err: unknown) => setError(errorText(err)));
  };
  const moveAction = (index: number, delta: -1 | 1): void => {
    const target = index + delta;
    if (target < 0 || target >= actions.length) return;
    const next = [...actions];
    const current = next[index];
    const other = next[target];
    if (!current || !other) return;
    next[index] = other;
    next[target] = current;
    setEditing(null);
    void writeActions(next);
  };
  const addAction = (): void => {
    if (!isLucideIconName(newIcon) || !newDescription.trim() || !newCommand.trim()) return;
    void writeActions([
      ...actions,
      { id: crypto.randomUUID(), icon: newIcon, description: newDescription.trim(),
        command: newCommand, terminal: newTerminal,
        ...(newTerminal === 'iris' ? { onRepeat: newRepeat } : {}) },
    ]).then((saved) => {
      if (saved) {
        setNewDescription('');
        setNewCommand('');
        setNewRepeat('new');
        setShowAdd(false);
      }
    });
  };

  const header = (
    <PanelHeader
      heading={t('projectSettings.toolbarActions')}
      description={t('projectSettings.description')}
      actions={projectOpen && !(loading && !snapshot) && (
        <Button
          size="sm"
          variant="outline"
          aria-expanded={showAdd}
          disabled={blocked}
          onClick={() => setShowAdd((v) => !v)}
        >
          <Plus />
          {t('projectSettings.addAction')}
        </Button>
      )}
    />
  );

  if (!projectOpen) {
    return (
      <div>
        {header}
        <Placeholder>{t('projectSettings.needProject')}</Placeholder>
        <CommandTrustProjects setError={setError} />
      </div>
    );
  }

  return (
    <div>
      {header}
      {(error || snapshot?.error) && <Notice tone="error">{error ?? snapshot?.error}</Notice>}
      {snapshot && snapshot.diagnostics.length > 0 && (
        <Notice tone="warning">{[t('projectSettings.repairActions'), ...snapshot.diagnostics].join('\n')}</Notice>
      )}
      {stale && <Notice tone="warning">{t('projectSettings.changedExternally')}</Notice>}
      {loading && !snapshot ? (
        <Placeholder>{t('common.loading')}</Placeholder>
      ) : (
        <SettingGroup>
          {showAdd && (
            <div className="rounded-t-xl bg-muted/40 p-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t('projectSettings.icon')}>
                  <IconNameInput value={newIcon} onCommit={setNewIcon} />
                </Field>
                <Field label={t('projectSettings.actionDescription')}>
                  <Input
                    value={newDescription}
                    placeholder={t('projectSettings.descriptionPlaceholder')}
                    onChange={(event) => setNewDescription(event.target.value)}
                  />
                </Field>
                <Field label={t('projectSettings.command')} className="sm:col-span-2">
                  <Input
                    value={newCommand}
                    className="font-mono text-xs"
                    placeholder={t('projectSettings.commandPlaceholder')}
                    onChange={(event) => setNewCommand(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') addAction();
                    }}
                  />
                </Field>
              </div>
              <div className="mt-3 space-y-3">
                <RunOptions terminal={newTerminal} repeat={newRepeat} onChange={(terminal, repeat) => {
                  setNewTerminal(terminal);
                  setNewRepeat(repeat);
                }} />
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setShowAdd(false)}>
                    {t('common.cancel')}
                  </Button>
                  <Button
                    size="sm"
                    disabled={blocked || !isLucideIconName(newIcon) || !newDescription.trim() || !newCommand.trim()}
                    onClick={addAction}
                  >
                    <Plus />
                    {t('projectSettings.addAction')}
                  </Button>
                </div>
              </div>
            </div>
          )}
          {actions.map((action, index) => (
            <ListRow
              key={action.id ?? `legacy:${index}`}
              leading={
                <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10">
                  <LucideDynamicIcon name={action.icon} className="size-4 text-primary" />
                </span>
              }
              heading={action.description}
              subtitle={
                <>
                  <span className="font-mono">{action.command}</span>
                  <span> · {action.terminal === 'iris' ? t('projectSettings.irisTerminal') : t('projectSettings.systemTerminal')}</span>
                  {action.terminal === 'iris' && <span> · {t(action.onRepeat === 'restart' ? 'projectSettings.restart' : 'projectSettings.openNew')}</span>}
                  <span> · {t(snapshot?.commandTrust[index]?.remembered ? 'projectSettings.trustRemembered' : 'projectSettings.trustAsk')}</span>
                </>
              }
              trailing={
                <>
                  {snapshot?.commandTrust[index]?.remembered && (
                    <RowAction label={t('projectSettings.revokeCommand', { description: action.description })}
                      onClick={() => revoke(snapshot.commandTrust[index]?.digest)}>
                      <ShieldOff />
                    </RowAction>
                  )}
                  <RowAction label={t('projectSettings.edit')} disabled={blocked}
                    onClick={() => setEditing(!snapshot || (!stale && editing?.index === index) ? null : { index, revision: snapshot.revision })}>
                    <Pencil />
                  </RowAction>
                  <RowAction
                    label={t('projectSettings.moveUp', { description: action.description })}
                    disabled={blocked || index === 0}
                    onClick={() => moveAction(index, -1)}
                  >
                    <ChevronUp />
                  </RowAction>
                  <RowAction
                    label={t('projectSettings.moveDown', { description: action.description })}
                    disabled={blocked || index === actions.length - 1}
                    onClick={() => moveAction(index, 1)}
                  >
                    <ChevronDown />
                  </RowAction>
                  <RowAction
                    danger
                    disabled={blocked}
                    label={t('projectSettings.remove', { description: action.description })}
                    onClick={() => {
                      setEditing(null);
                      void writeActions(actions.filter((_, i) => i !== index));
                    }}
                  >
                    <Trash2 />
                  </RowAction>
                </>
              }
            >
              {!blocked && !stale && editing?.index === index && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t('projectSettings.icon')}>
                    <IconNameInput value={action.icon} onCommit={(icon) => patchAction(index, { icon })} />
                  </Field>
                  <Field label={t('projectSettings.actionDescription')}>
                    <CommitInput value={action.description} onCommit={(description) => patchAction(index, { description })} />
                  </Field>
                  <Field label={t('projectSettings.command')} className="sm:col-span-2">
                    <CommitInput mono value={action.command} onCommit={(command) => patchAction(index, { command })} />
                  </Field>
                  <RunOptions terminal={action.terminal} repeat={action.onRepeat ?? 'new'}
                    onChange={(terminal, onRepeat) => patchAction(index, { terminal, onRepeat })} />
                </div>
              )}
            </ListRow>
          ))}
          {actions.length === 0 && !showAdd && <EmptyRow>{t('projectSettings.noActions')}</EmptyRow>}
        </SettingGroup>
      )}
      {snapshot?.commandTrust.some((entry) => entry.remembered) && (
        <div className="mt-3 flex justify-end">
          <Button size="sm" variant="outline" onClick={() => revoke()}>
            <ShieldOff />
            {t('projectSettings.revokeProject')}
          </Button>
        </div>
      )}
      <CommandTrustProjects setError={setError} />
    </div>
  );
}
