/** Project settings — project-owned toolbar commands in the project settings file. */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp, Pencil, Plus, Trash2 } from 'lucide-react';
import type { ProjectCommandTerminal, ProjectToolbarAction } from '@shared/types';
import { pipeline } from '@renderer/cpu';
import { useProject } from '@renderer/stores/project-store';
import { useProjectSettings } from '@renderer/stores/project-settings-store';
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

export function ProjectPanel({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const { phase, scan } = useProject();
  const { snapshot, loading, error } = useProjectSettings();
  const projectOpen = phase === 'ready' && (scan?.hasIris ?? false);
  const actions = snapshot?.settings.toolbar.actions ?? [];
  const [editing, setEditing] = useState<number | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newIcon, setNewIcon] = useState('rocket');
  const [newDescription, setNewDescription] = useState('');
  const [newCommand, setNewCommand] = useState('');
  const [newTerminal, setNewTerminal] = useState<ProjectCommandTerminal>('iris');

  const terminalOptions: Array<{ value: ProjectCommandTerminal; label: string }> = [
    { value: 'iris', label: t('projectSettings.irisTerminal') },
    { value: 'system', label: t('projectSettings.systemTerminal') },
  ];

  const writeActions = async (next: ProjectToolbarAction[]): Promise<boolean> => {
    if (!snapshot || snapshot.error) return false;
    setError(null);
    try {
      await pipeline.dispatch('project-settings.update-toolbar', {
        actions: next,
        expectedRevision: snapshot.revision,
      });
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    }
  };
  const patchAction = (index: number, patch: Partial<ProjectToolbarAction>): void => {
    void writeActions(actions.map((action, i) => (i === index ? { ...action, ...patch } : action)));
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
      { icon: newIcon, description: newDescription.trim(), command: newCommand.trim(), terminal: newTerminal },
    ]).then((saved) => {
      if (saved) {
        setNewDescription('');
        setNewCommand('');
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
          disabled={!!snapshot?.error}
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
      </div>
    );
  }

  return (
    <div>
      {header}
      {(error || snapshot?.error) && <Notice tone="error">{error ?? snapshot?.error}</Notice>}
      {snapshot && snapshot.diagnostics.length > 0 && (
        <Notice tone="warning">{snapshot.diagnostics.join('\n')}</Notice>
      )}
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
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <Segmented value={newTerminal} options={terminalOptions} onChange={setNewTerminal} />
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setShowAdd(false)}>
                    {t('common.cancel')}
                  </Button>
                  <Button
                    size="sm"
                    disabled={!!snapshot?.error || !isLucideIconName(newIcon) || !newDescription.trim() || !newCommand.trim()}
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
              key={`${index}:${action.icon}:${action.description}`}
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
                </>
              }
              trailing={
                <>
                  <RowAction label={t('projectSettings.edit')} onClick={() => setEditing(editing === index ? null : index)}>
                    <Pencil />
                  </RowAction>
                  <RowAction
                    label={t('projectSettings.moveUp', { description: action.description })}
                    disabled={index === 0}
                    onClick={() => moveAction(index, -1)}
                  >
                    <ChevronUp />
                  </RowAction>
                  <RowAction
                    label={t('projectSettings.moveDown', { description: action.description })}
                    disabled={index === actions.length - 1}
                    onClick={() => moveAction(index, 1)}
                  >
                    <ChevronDown />
                  </RowAction>
                  <RowAction
                    danger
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
              {editing === index && (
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
                  <div className="sm:col-span-2">
                    <Segmented
                      value={action.terminal}
                      options={terminalOptions}
                      onChange={(terminal) => patchAction(index, { terminal })}
                    />
                  </div>
                </div>
              )}
            </ListRow>
          ))}
          {actions.length === 0 && !showAdd && <EmptyRow>{t('projectSettings.noActions')}</EmptyRow>}
        </SettingGroup>
      )}
    </div>
  );
}
