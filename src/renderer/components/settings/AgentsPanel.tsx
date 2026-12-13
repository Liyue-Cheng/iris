/**
 * Agent launchers — the X list behind "Open with X" — plus the machine-level
 * context-injection adapters. The protocol layer is unchanged: the shell only
 * sets FOCUS_DOC. Injection = the focus-context script (machine level, owned by
 * the app) + a SessionStart hook in each agent CLI's own config (owned by the
 * user; Iris only detects, suggests, and writes after confirmation).
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp, Copy, Pencil, Plus, SquareTerminal, Trash2 } from 'lucide-react';
import {
  AGENT_PRESETS,
  type AgentConfig,
  type DeepPartial,
  type HookCliInfo,
  type InjectionState,
  type Settings,
} from '@shared/types';
import { CHANNELS } from '@shared/protocol';
import { pipeline } from '@renderer/cpu';
import { useSettings } from '@renderer/stores/settings-store';
import { Button } from '@renderer/components/ui/button';
import { Input } from '@renderer/components/ui/input';
import { confirmDialog } from '@renderer/components/ui/confirm-dialog';
import {
  CommitInput,
  EmptyRow,
  Field,
  ListRow,
  Notice,
  PanelHeader,
  RowAction,
  Segmented,
  SettingGroup,
  StatusPill,
  errorText,
  updateSettings,
  type SetError,
} from './primitives';

const HOOK_STATE_META: Record<
  HookCliInfo['state'],
  { labelKey: 'settings.configured' | 'settings.stale' | 'settings.hookMissing' | 'settings.cliMissing'; cls: string }
> = {
  configured: { labelKey: 'settings.configured', cls: 'bg-rp-pine/20 text-[var(--rp-pine)]' },
  stale: { labelKey: 'settings.stale', cls: 'bg-rp-gold/20 text-[var(--rp-gold)]' },
  'not-configured': { labelKey: 'settings.hookMissing', cls: 'bg-rp-gold/20 text-[var(--rp-gold)]' },
  'cli-not-found': { labelKey: 'settings.cliMissing', cls: 'bg-muted text-muted-foreground' },
};

function uniqueAgentId(preferred: string, agents: readonly AgentConfig[]): string {
  const base = preferred
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'agent';
  const ids = new Set(agents.map((agent) => agent.id));
  if (!ids.has(base)) return base;
  let suffix = 2;
  while (ids.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

export function AgentsPanel({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const settings = useSettings();
  const agents = settings?.agents ?? [];
  const [inj, setInj] = useState<InjectionState | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newCommand, setNewCommand] = useState('');

  const refreshInj = async (): Promise<void> => {
    try {
      setInj(await window.api.invoke<undefined, InjectionState>(CHANNELS.AGENT_INJECTION_STATE));
    } catch (err) {
      setError(errorText(err));
    }
  };
  useEffect(() => {
    void refreshInj();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const writeAgents = (next: AgentConfig[]): void => {
    void updateSettings({ agents: next } as DeepPartial<Settings>, setError);
  };
  const patchAgent = (id: string, patch: Partial<AgentConfig>): void => {
    writeAgents(agents.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  };
  const addPreset = (preset: AgentConfig): void => {
    writeAgents([...agents, { ...preset, id: uniqueAgentId(preset.id, agents) }]);
  };
  const addCustom = (): void => {
    const label = newLabel.trim();
    if (!label) return;
    writeAgents([...agents, { id: uniqueAgentId(label, agents), label, command: newCommand.trim() }]);
    setNewLabel('');
    setNewCommand('');
    setShowAdd(false);
  };
  const moveAgent = (index: number, delta: -1 | 1): void => {
    const target = index + delta;
    if (target < 0 || target >= agents.length) return;
    const next = [...agents];
    const current = next[index];
    const destination = next[target];
    if (!current || !destination) return;
    next[index] = destination;
    next[target] = current;
    writeAgents(next);
  };
  const duplicateAgent = (agent: AgentConfig): void => {
    writeAgents([
      ...agents,
      { ...agent, id: uniqueAgentId(agent.id, agents), label: t('settings.launcherCopyName', { name: agent.label }) },
    ]);
  };

  const installCliHook = async (cli: HookCliInfo): Promise<void> => {
    const confirmed = await confirmDialog({
      title: cli.state === 'stale' ? t('settings.updateHook') : t('settings.writeHook'),
      message: t('settings.writeCliConfig', {
        action: cli.state === 'stale' ? t('settings.updateAction') : t('settings.writeAction'),
        cli: cli.label,
      }) + `\n\n${cli.configPath}`,
      confirmText: t('settings.confirmWrite'),
      tone: 'default',
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      // The hook calls the script — make sure the script exists first.
      if (inj && inj.script.state !== 'current') {
        await pipeline.dispatch('agent.install-focus-script', {});
      }
      await pipeline.dispatch('agent.install-hook', { cliId: cli.id });
      await refreshInj();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const removeCliHook = async (cli: HookCliInfo): Promise<void> => {
    const confirmed = await confirmDialog({
      title: t('settings.removeHook'),
      message: t('settings.removeHookConfirm', { cli: cli.label }),
      confirmText: t('settings.confirmRemoveHook'),
      tone: 'destructive',
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await pipeline.dispatch('agent.remove-hook', { cliId: cli.id });
      await refreshInj();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PanelHeader
        heading={t('settings.agents')}
        description={t('settings.agentsIntro')}
        actions={
          <Button size="sm" variant="outline" aria-expanded={showAdd} onClick={() => setShowAdd((value) => !value)}>
            <Plus />
            {t('settings.addLauncher')}
          </Button>
        }
      />

      <SettingGroup>
        {showAdd && (
          <div className="space-y-4 rounded-t-xl bg-muted/40 p-4">
            <div>
              <div className="mb-2 text-xs font-medium text-muted-foreground">{t('settings.launcherPresets')}</div>
              <div className="flex flex-wrap gap-2">
                {AGENT_PRESETS.map((preset) => (
                  <Button
                    key={preset.id}
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-label={preset.command || t('settings.plainTerminal')}
                    onClick={() => addPreset(preset)}
                  >
                    <Plus />
                    {preset.label}
                  </Button>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-2 text-xs font-medium text-muted-foreground">{t('settings.customLauncher')}</div>
              <div className="flex flex-wrap gap-2">
                <Input
                  value={newLabel}
                  className="w-40"
                  placeholder={t('settings.launcherNamePlaceholder')}
                  aria-label={t('settings.displayName')}
                  onChange={(event) => setNewLabel(event.target.value)}
                />
                <Input
                  value={newCommand}
                  className="min-w-[12rem] flex-1 font-mono text-xs"
                  placeholder={t('settings.launcherCommandPlaceholder')}
                  aria-label={t('settings.command')}
                  onChange={(event) => setNewCommand(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') addCustom();
                  }}
                />
                <Button size="sm" className="h-9" disabled={!newLabel.trim()} onClick={addCustom}>
                  {t('settings.addCustomLauncher')}
                </Button>
              </div>
            </div>
          </div>
        )}
        {agents.map((a, index) => (
          <ListRow
            key={a.id}
            leading={
              <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <SquareTerminal className="size-4" />
              </span>
            }
            heading={a.label}
            subtitle={<span className="font-mono">{a.command || t('settings.plainTerminal')}</span>}
            trailing={
              <>
                <RowAction label={t('settings.editLauncher')} onClick={() => setEditing(editing === a.id ? null : a.id)}>
                  <Pencil />
                </RowAction>
                <RowAction label={t('settings.moveLauncherUp', { agent: a.label })} disabled={index === 0} onClick={() => moveAgent(index, -1)}>
                  <ChevronUp />
                </RowAction>
                <RowAction
                  label={t('settings.moveLauncherDown', { agent: a.label })}
                  disabled={index === agents.length - 1}
                  onClick={() => moveAgent(index, 1)}
                >
                  <ChevronDown />
                </RowAction>
                <RowAction label={t('settings.duplicateLauncher', { agent: a.label })} onClick={() => duplicateAgent(a)}>
                  <Copy />
                </RowAction>
                <RowAction
                  danger
                  label={agents.length <= 1 ? t('settings.keepAgent') : t('settings.removeAgent', { agent: a.label })}
                  disabled={agents.length <= 1}
                  onClick={() => writeAgents(agents.filter((x) => x.id !== a.id))}
                >
                  <Trash2 />
                </RowAction>
              </>
            }
          >
            {editing === a.id && (
              <div className="grid gap-3 sm:grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)]">
                <Field label={t('settings.displayName')}>
                  <CommitInput value={a.label} onCommit={(v) => patchAgent(a.id, { label: v })} />
                </Field>
                <Field label={t('settings.command')}>
                  <CommitInput
                    mono
                    value={a.command}
                    placeholder={t('settings.plainTerminal')}
                    onCommit={(v) => patchAgent(a.id, { command: v })}
                  />
                </Field>
                <Field
                  label={t('settings.statusProtocol')}
                  hint={t('settings.statusProtocolHint')}
                  className="sm:col-span-2"
                >
                  <Segmented
                    value={a.statusProtocol ?? 'activity'}
                    options={[
                      { value: 'osc7501', label: t('settings.statusProtocolOsc') },
                      { value: 'activity', label: t('settings.statusProtocolActivity') },
                    ]}
                    onChange={(v) => patchAgent(a.id, { statusProtocol: v })}
                  />
                </Field>
              </div>
            )}
          </ListRow>
        ))}
        {agents.length === 0 && !showAdd && <EmptyRow>{t('settings.launcherPresets')}</EmptyRow>}
      </SettingGroup>

      <SettingGroup title={t('settings.contextInjection')} description={t('settings.contextIntro')}>
        {inj && inj.script.state !== 'current' && (
          <div className="px-4 pt-3">
            <Notice
              tone="warning"
              className="mb-0"
              heading={inj.script.state === 'stale' ? t('settings.staleSyncFailed') : t('settings.missingSyncFailed')}
            >
              <span className="break-all">{inj.script.path}</span>
            </Notice>
          </div>
        )}
        {inj === null && <EmptyRow>{t('common.loading')}</EmptyRow>}
        {(inj?.clis ?? []).map((cli) => (
          <ListRow
            key={cli.id}
            heading={cli.label}
            subtitle={<span className="font-mono">{cli.configPath}</span>}
            trailing={
              <div className="flex items-center gap-2">
                <StatusPill className={HOOK_STATE_META[cli.state].cls}>
                  {t(HOOK_STATE_META[cli.state].labelKey)}
                </StatusPill>
                {(cli.state === 'not-configured' || cli.state === 'stale') && (
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => void installCliHook(cli)}>
                    {cli.state === 'stale' ? t('settings.updateHook') : t('settings.writeHook')}
                  </Button>
                )}
                {(cli.state === 'configured' || cli.state === 'stale') && (
                  <RowAction danger label={t('settings.removeHook')} disabled={busy} onClick={() => void removeCliHook(cli)}>
                    <Trash2 />
                  </RowAction>
                )}
              </div>
            }
          >
            {cli.detail && cli.id === 'codex' ? (
              <p className="text-xs leading-snug text-muted-foreground">{cli.detail}</p>
            ) : undefined}
          </ListRow>
        ))}
      </SettingGroup>

      <p className="px-1 text-xs leading-relaxed text-muted-foreground">{t('settings.noHookFallback')}</p>
    </div>
  );
}
