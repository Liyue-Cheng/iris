/**
 * Iris Agent settings — a small master/detail flow inside the dialog:
 *   list    → feature switch, built-in tools, provider cards
 *   add     → new provider profile form
 *   profile → one provider: credential, model directory (collapsible rows)
 * Handlers, IPC channels and payload shapes are unchanged from the previous
 * single-page implementation; only the presentation is split up.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  ImageIcon,
  KeyRound,
  Plus,
  RefreshCw,
  Server,
  Trash2,
} from 'lucide-react';
import type { IrisAgentConfiguredModel, IrisAgentProviderCatalog } from '@shared/types';
import { CHANNELS, EVENTS } from '@shared/protocol';
import { useSettings } from '@renderer/stores/settings-store';
import { useJtpTools } from '@renderer/stores/jtp-store';
import { Button } from '@renderer/components/ui/button';
import { Input } from '@renderer/components/ui/input';
import { NumberInput } from '@renderer/components/ui/number-input';
import { Select } from '@renderer/components/ui/select';
import { confirmDialog } from '@renderer/components/ui/confirm-dialog';
import { cn } from '@renderer/lib/utils';
import {
  EmptyRow,
  Field,
  ListRow,
  PanelHeader,
  RowAction,
  SettingGroup,
  SettingRow,
  StatusPill,
  ToggleSwitch,
  errorText,
  updateSettings,
  type SetError,
} from './primitives';

type View = { kind: 'list' } | { kind: 'add' } | { kind: 'profile'; id: string };

const CONTEXT_PRESETS = [128_000, 256_000, 512_000, 1_000_000];

function formatTokens(value: number): string {
  if (value >= 1_000_000 && value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value >= 1000 && value % 1000 === 0) return `${value / 1000}K`;
  return value.toLocaleString();
}

const FALLBACK_TOOLS = [
  ['read', '读取文件'], ['edit', '编辑文件'], ['write', '写入文件'], ['terminal', '终端'],
  ['task_start', '启动后台任务'], ['task_get', '查看后台任务'], ['task_list', '列出后台任务'], ['task_cancel', '取消后台任务'],
] as const;

function SecretInput({
  value,
  onChange,
  onEnter,
  placeholder,
  disabled,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  onEnter?: () => void;
  placeholder: string;
  disabled?: boolean;
  ariaLabel: string;
}): JSX.Element {
  const { t } = useTranslation();
  const [show, setShow] = useState(false);
  return (
    <div className="relative min-w-0 flex-1">
      <Input
        type={show ? 'text' : 'password'}
        value={value}
        disabled={disabled}
        autoComplete="new-password"
        spellCheck={false}
        aria-label={ariaLabel}
        placeholder={placeholder}
        className="pr-9 font-mono text-xs"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && onEnter) {
            event.preventDefault();
            onEnter();
          }
        }}
      />
      <button
        type="button"
        disabled={disabled}
        aria-label={show ? t('settings.hideApiKey') : t('settings.showApiKey')}
        onClick={() => setShow((current) => !current)}
        className="absolute right-1 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
      >
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

export function IrisAgentPanel({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const settings = useSettings();
  const jtpTools = useJtpTools();
  const [view, setView] = useState<View>({ kind: 'list' });
  const [catalog, setCatalog] = useState<IrisAgentProviderCatalog | null>(null);
  const [templateId, setTemplateId] = useState('openai');
  const [profileName, setProfileName] = useState('');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [editingModels, setEditingModels] = useState<Record<string, IrisAgentConfiguredModel[]>>({});
  const [modelDrafts, setModelDrafts] = useState<Record<string, string>>({});
  const [credentialDrafts, setCredentialDrafts] = useState<Record<string, string>>({});
  const [customParameterDrafts, setCustomParameterDrafts] = useState<Record<string, string>>({});
  const [expandedModel, setExpandedModel] = useState<string | null>(null);
  const [tokenEdit, setTokenEdit] = useState<'clean' | 'dirty' | 'invalid'>('clean');

  // A field can unmount without a blur when the active model changes.
  useEffect(() => setTokenEdit('clean'), [view, expandedModel]);

  const refresh = async (): Promise<void> => {
    try {
      const next = await window.api.invoke<undefined, IrisAgentProviderCatalog>(CHANNELS.IRIS_AGENT_PROVIDERS);
      setCatalog(next);
      setError(next.error ?? null);
    } catch (error) {
      setError(errorText(error));
    }
  };

  useEffect(() => {
    void refresh();
    return window.api.on(EVENTS.IRIS_AGENT_PROVIDERS_CHANGED, () => void refresh());
    // The provider projection is machine-level and refreshes only on explicit events.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const templates = catalog?.templates ?? [];
  const profiles = catalog?.profiles ?? [];
  const selectedTemplate = templates.find((template) => template.id === templateId);

  useEffect(() => {
    if (templates.length === 0 || selectedTemplate) return;
    const fallback = templates[0]!;
    setTemplateId(fallback.id);
    setBaseUrl(fallback.defaultBaseUrl);
  }, [templates, selectedTemplate]);

  // A profile removed elsewhere drops the detail page back to the list.
  useEffect(() => {
    if (view.kind === 'profile' && catalog && !catalog.profiles.some((p) => p.id === view.id)) {
      setView({ kind: 'list' });
    }
  }, [catalog, view]);

  const addProfile = async (): Promise<void> => {
    if (!selectedTemplate || !profileName.trim() || !apiKey.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const before = new Set(profiles.map((p) => p.id));
      const next = await window.api.invoke<
        { name: string; templateId: string; baseUrl: string; apiKey: string },
        IrisAgentProviderCatalog
      >(CHANNELS.IRIS_AGENT_PROVIDER_PROFILE_ADD, { name: profileName, templateId, baseUrl, apiKey });
      setCatalog(next);
      setError(next.error ?? null);
      setProfileName('');
      setApiKey('');
      const created = next.profiles.find((p) => !before.has(p.id));
      setView(created ? { kind: 'profile', id: created.id } : { kind: 'list' });
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const removeProfile = async (profileId: string, name: string): Promise<void> => {
    const confirmed = await confirmDialog({
      title: t('settings.removeProviderProfile'),
      message: t('settings.removeProviderProfileConfirm', { profile: name }),
      confirmText: t('settings.removeCredential'),
      tone: 'destructive',
    });
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    try {
      const next = await window.api.invoke<{ profileId: string }, IrisAgentProviderCatalog>(
        CHANNELS.IRIS_AGENT_PROVIDER_PROFILE_REMOVE,
        { profileId },
      );
      setCatalog(next);
      setError(next.error ?? null);
      setView({ kind: 'list' });
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const updateProfileCredential = async (profileId: string): Promise<void> => {
    const nextApiKey = (credentialDrafts[profileId] ?? '').trim();
    if (!nextApiKey) return;
    setBusy(true);
    setError(null);
    try {
      const next = await window.api.invoke<{ profileId: string; apiKey: string }, IrisAgentProviderCatalog>(
        CHANNELS.IRIS_AGENT_PROVIDER_PROFILE_SET_KEY,
        { profileId, apiKey: nextApiKey },
      );
      setCatalog(next);
      setCredentialDrafts((current) => ({ ...current, [profileId]: '' }));
      setError(next.error ?? null);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const clearModelDraft = (profileId: string, submitted?: IrisAgentConfiguredModel[]): void => {
    setEditingModels((current) => {
      if (submitted && current[profileId] !== submitted) return current;
      const next = { ...current };
      delete next[profileId];
      return next;
    });
  };

  const saveModels = async (profileId: string): Promise<void> => {
    const models = editingModels[profileId];
    if (!models?.length || tokenEdit !== 'clean') return;
    setBusy(true);
    setError(null);
    try {
      const next = await window.api.invoke<{ profileId: string; models: IrisAgentConfiguredModel[] }, IrisAgentProviderCatalog>(
        CHANNELS.IRIS_AGENT_PROVIDER_PROFILE_MODELS,
        { profileId, models },
      );
      setCatalog(next);
      // Show normalized token limits returned by main, keeping any newer edits.
      if (!next.error) clearModelDraft(profileId, models);
      setError(next.error ?? null);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const discoverModels = async (profileId: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const next = await window.api.invoke<{ profileId: string }, IrisAgentProviderCatalog>(
        CHANNELS.IRIS_AGENT_PROVIDER_PROFILE_DISCOVER,
        { profileId },
      );
      setCatalog(next);
      setEditingModels((current) => ({
        ...current,
        [profileId]: next.profiles.find((item) => item.id === profileId)?.models ?? [],
      }));
      setError(next.error ?? null);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const addManualModel = (profileId: string): void => {
    const modelId = (modelDrafts[profileId] ?? '').trim();
    if (!modelId) return;
    const profile = profiles.find((item) => item.id === profileId);
    const models = editingModels[profileId] ?? profile?.models ?? [];
    if (models.some((model) => model.modelId === modelId)) return;
    setEditingModels((current) => ({
      ...current,
      [profileId]: [...models, {
        modelId,
        displayName: modelId,
        input: ['text'],
        contextWindowTokens: 128_000,
        maxOutputTokens: 16_384,
        reserveOutputTokens: 16_384,
        keepRecentTokens: 20_000,
        compactTrigger: 112_000,
        customParameters: {},
        enabled: true,
        source: 'manual',
      }],
    }));
    setModelDrafts((current) => ({ ...current, [profileId]: '' }));
    setExpandedModel(`${profileId}:${modelId}`);
  };

  // ── Add page ────────────────────────────────────────────────────
  if (view.kind === 'add') {
    const canAdd = !busy
      && !!selectedTemplate
      && !!profileName.trim()
      && !(!baseUrl.trim() && !selectedTemplate.defaultBaseUrl)
      && !!apiKey.trim();
    return (
      <div>
        <BackLink onClick={() => setView({ kind: 'list' })} />
        <PanelHeader heading={t('settings.addProviderProfile')} description={t('settings.irisAgentDescription')} />
        <SettingGroup>
          <div className="grid gap-4 px-4 py-4 sm:grid-cols-2">
            <Field label={t('settings.providerTemplate')} hint={t('settings.providerTemplateHint')}>
              <Select
                value={templateId}
                ariaLabel={t('settings.providerTemplate')}
                options={templates.map((template) => ({ value: template.id, label: template.name }))}
                disabled={busy || templates.length === 0}
                onChange={(nextId) => {
                  const nextTemplate = templates.find((template) => template.id === nextId);
                  setTemplateId(nextId);
                  setBaseUrl(nextTemplate?.defaultBaseUrl ?? '');
                  setApiKey('');
                }}
              />
            </Field>
            <Field label={t('settings.providerProfileName')} hint={t('settings.providerProfileNameHint')}>
              <Input
                value={profileName}
                disabled={busy || !selectedTemplate}
                spellCheck={false}
                placeholder={t('settings.providerProfileNamePlaceholder')}
                onChange={(event) => setProfileName(event.target.value)}
              />
            </Field>
            <Field label={t('settings.baseUrl')} hint={t('settings.baseUrlHint')} className="sm:col-span-2">
              <Input
                value={baseUrl}
                disabled={busy || !selectedTemplate}
                type="url"
                spellCheck={false}
                className="font-mono text-xs"
                placeholder={t('settings.baseUrlPlaceholder')}
                onChange={(event) => setBaseUrl(event.target.value)}
              />
            </Field>
            <Field label={t('settings.apiKey')} hint={t('settings.apiKeyHint')} className="sm:col-span-2">
              <SecretInput
                value={apiKey}
                disabled={busy || !selectedTemplate}
                ariaLabel={t('settings.apiKey')}
                placeholder={t('settings.apiKeyPlaceholder')}
                onChange={setApiKey}
                onEnter={() => addProfile().catch(() => undefined)}
              />
            </Field>
          </div>
          <div className="flex justify-end gap-2 bg-muted/30 px-4 py-3">
            <Button variant="ghost" size="sm" onClick={() => setView({ kind: 'list' })}>
              {t('common.cancel')}
            </Button>
            <Button size="sm" disabled={!canAdd} onClick={() => addProfile().catch(() => undefined)}>
              <Plus />
              {t('settings.addProvider')}
            </Button>
          </div>
        </SettingGroup>
      </div>
    );
  }

  // ── Profile detail page ─────────────────────────────────────────
  const profile = view.kind === 'profile' ? profiles.find((p) => p.id === view.id) : undefined;
  if (view.kind === 'profile' && profile) {
    const template = templates.find((candidate) => candidate.id === profile.templateId);
    const resolvedBaseUrl = profile.baseUrl || template?.defaultBaseUrl || '';
    const models = editingModels[profile.id] ?? profile.models ?? [];
    // A valid in-progress edit enables Save before the click blurs the field.
    const modelsDirty = tokenEdit !== 'clean' || (editingModels[profile.id] !== undefined
      && JSON.stringify(editingModels[profile.id]) !== JSON.stringify(profile.models ?? []));
    const tokenInput = { min: 1, integer: true, disabled: busy, onEditStateChange: setTokenEdit };
    const patchModel = (index: number, patch: (model: IrisAgentConfiguredModel) => IrisAgentConfiguredModel): void => {
      setEditingModels((current) => ({
        ...current,
        [profile.id]: models.map((item, itemIndex) => (itemIndex === index ? patch(item) : item)),
      }));
    };

    return (
      <div className="pb-16">
        <BackLink onClick={() => setView({ kind: 'list' })} />
        <PanelHeader
          heading={profile.name}
          description={<span className="font-mono text-xs">{template?.name ?? t('settings.provider')} · {resolvedBaseUrl}</span>}
          actions={
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={busy}
              onClick={() => removeProfile(profile.id, profile.name).catch(() => undefined)}
            >
              <Trash2 />
              {t('settings.removeProviderProfile')}
            </Button>
          }
        />

        <SettingGroup title={t('settings.apiKey')}>
          <SettingRow
            label={profile.hasCredential ? t('settings.credentialSaved') : t('settings.credentialMissing')}
            hint={t('settings.apiKeyHint')}
            stack
          >
            <div className="flex gap-2">
              <SecretInput
                value={credentialDrafts[profile.id] ?? ''}
                disabled={busy}
                ariaLabel={t('settings.apiKey')}
                placeholder={profile.hasCredential ? t('settings.apiKeyConfiguredPlaceholder') : t('settings.apiKeyPlaceholder')}
                onChange={(value) => setCredentialDrafts((current) => ({ ...current, [profile.id]: value }))}
                onEnter={() => updateProfileCredential(profile.id).catch(() => undefined)}
              />
              <Button
                type="button"
                variant="outline"
                className="h-9 shrink-0"
                disabled={busy || !(credentialDrafts[profile.id] ?? '').trim()}
                onClick={() => updateProfileCredential(profile.id).catch(() => undefined)}
              >
                <KeyRound />
                {t('settings.updateCredential')}
              </Button>
            </div>
          </SettingRow>
        </SettingGroup>

        <SettingGroup
          title={`${t('settings.modelDirectory')} · ${t('settings.modelCount', { count: models.length })}`}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => discoverModels(profile.id).catch(() => undefined)}
            >
              <RefreshCw className={cn(busy && 'animate-spin')} />
              {t('settings.fetchModels')}
            </Button>
          }
        >
          {models.length === 0 && <EmptyRow>{t('settings.modelEmpty')}</EmptyRow>}
          {models.map((model, index) => {
            const key = `${profile.id}:${model.modelId}`;
            const open = expandedModel === key;
            const draftKey = `${profile.id}:${index}`;
            const hasImage = model.input?.includes('image') === true;
            const outputLimit = Math.max(1, model.contextWindowTokens - 1);
            const setContextWindow = (value: number): void => {
              const limit = Math.max(1, value - 1);
              patchModel(index, (item) => ({
                ...item,
                contextWindowTokens: value,
                maxOutputTokens: Math.min(item.maxOutputTokens, limit),
                reserveOutputTokens: Math.min(item.reserveOutputTokens, limit),
                compactTrigger: Math.max(1, value - item.reserveOutputTokens),
              }));
            };
            return (
              <div key={`${model.modelId}-${index}`}>
                <div className="flex items-center gap-2 px-4 py-2.5">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setExpandedModel(open ? null : key)}
                    className="-mx-2 flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-muted"
                  >
                    {open
                      ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                      : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] text-foreground">{model.displayName || model.modelId}</span>
                      {model.displayName && model.displayName !== model.modelId && (
                        <span className="block truncate font-mono text-[11px] text-muted-foreground">{model.modelId}</span>
                      )}
                    </span>
                    {hasImage && <ImageIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label={t('settings.imageInput')} />}
                    <StatusPill className="bg-muted font-mono text-muted-foreground">
                      {formatTokens(model.contextWindowTokens)}
                    </StatusPill>
                  </button>
                  <RowAction
                    danger
                    label={t('settings.deleteModel')}
                    onClick={() => setEditingModels((current) => ({
                      ...current,
                      [profile.id]: models.filter((_, itemIndex) => itemIndex !== index),
                    }))}
                  >
                    <Trash2 />
                  </RowAction>
                </div>
                {open && (
                  <div className="grid gap-x-4 gap-y-6 border-t border-subtle bg-muted/20 px-4 py-4 sm:grid-cols-2">
                    <div className="flex items-end gap-2 sm:col-span-2">
                      <Field label={t('settings.contextWindow')} className="flex-1">
                        <NumberInput
                          {...tokenInput}
                          value={model.contextWindowTokens}
                          onCommit={setContextWindow}
                        />
                      </Field>
                      <Select
                        value=""
                        disabled={busy}
                        ariaLabel={t('settings.contextWindowPreset')}
                        placeholder={t('settings.preset')}
                        options={CONTEXT_PRESETS.map((value) => ({ value: String(value), label: formatTokens(value) }))}
                        className="w-24 shrink-0 tabular-nums"
                        onChange={(raw) => setContextWindow(Number(raw))}
                      />
                    </div>
                    <Field label={t('settings.maxOutput')}>
                      <NumberInput
                        {...tokenInput}
                        max={outputLimit}
                        value={model.maxOutputTokens}
                        onCommit={(value) => patchModel(index, (item) => ({ ...item, maxOutputTokens: value }))}
                      />
                    </Field>
                    <Field label={t('settings.outputReserve')}>
                      <NumberInput
                        {...tokenInput}
                        max={outputLimit}
                        value={model.reserveOutputTokens}
                        onCommit={(value) => patchModel(index, (item) => ({
                          ...item,
                          reserveOutputTokens: value,
                          compactTrigger: Math.max(1, item.contextWindowTokens - value),
                        }))}
                      />
                    </Field>
                    <div className="flex items-center justify-between gap-3 sm:col-span-2">
                      <span className="text-xs font-medium text-muted-foreground">{t('settings.imageInput')}</span>
                      <ToggleSwitch
                        label={t('settings.imageInput')}
                        checked={hasImage}
                        onChange={(checked) => patchModel(index, (item) => ({
                          ...item,
                          input: checked ? ['text', 'image'] : ['text'],
                        }))}
                      />
                    </div>
                    <Field label={t('settings.customParameters')} className="sm:col-span-2">
                      <textarea
                        value={customParameterDrafts[draftKey] ?? JSON.stringify(model.customParameters ?? {}, null, 2)}
                        spellCheck={false}
                        className="min-h-24 w-full resize-y rounded-md border border-input bg-background px-3 py-2 font-mono text-[11px] outline-none focus:ring-1 focus:ring-ring"
                        onChange={(event) => {
                          setCustomParameterDrafts((current) => ({ ...current, [draftKey]: event.target.value }));
                          try {
                            const value: unknown = JSON.parse(event.target.value);
                            if (value && typeof value === 'object' && !Array.isArray(value)) {
                              patchModel(index, (item) => ({ ...item, customParameters: value as Record<string, unknown> }));
                            }
                          } catch { /* keep the current model until the JSON is valid */ }
                        }}
                        onBlur={() => setCustomParameterDrafts((current) => {
                          const next = { ...current };
                          delete next[draftKey];
                          return next;
                        })}
                      />
                    </Field>
                  </div>
                )}
              </div>
            );
          })}
          <div className="flex gap-2 px-4 py-3">
            <Input
              value={modelDrafts[profile.id] ?? ''}
              className="min-w-0 flex-1 font-mono text-xs"
              placeholder={t('settings.manualModelPlaceholder')}
              onChange={(event) => setModelDrafts((current) => ({ ...current, [profile.id]: event.target.value }))}
              onKeyDown={(event) => {
                if (event.key === 'Enter') addManualModel(profile.id);
              }}
            />
            <Button type="button" variant="outline" className="h-9" disabled={busy} onClick={() => addManualModel(profile.id)}>
              <Plus />
              {t('settings.addModel')}
            </Button>
          </div>
        </SettingGroup>

        {/* Model edits are a draft until saved: keep the save bar in reach. */}
        <div className="sticky bottom-0 -mx-1 mt-4 flex items-center justify-end gap-3 rounded-lg border border-subtle bg-card/95 px-4 py-2.5 shadow-sm backdrop-blur">
          <span className={cn('mr-auto text-xs', modelsDirty ? 'text-[var(--rp-gold)]' : 'text-muted-foreground')}>
            {modelsDirty ? t('settings.unsavedChanges') : t('settings.savedModels')}
          </span>
          {modelsDirty && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => clearModelDraft(profile.id)}
            >
              {t('settings.discardChanges')}
            </Button>
          )}
          <Button
            size="sm"
            disabled={busy || models.length === 0 || !modelsDirty || tokenEdit === 'invalid'}
            onClick={() => saveModels(profile.id).catch(() => undefined)}
          >
            {t('settings.saveModels')}
          </Button>
        </div>
      </div>
    );
  }

  // ── List page ───────────────────────────────────────────────────
  const tools = jtpTools.length
    ? jtpTools
    : FALLBACK_TOOLS.map(([id, title]) => ({
        id,
        title,
        description: '',
        provider: 'builtin',
        enabled: settings?.experimental.jtpTools?.[id] ?? true,
      }));

  return (
    <div>
      <PanelHeader heading={t('settings.irisAgent')} description={t('settings.irisAgentDescription')} />

      <SettingGroup>
        <SettingRow label={t('settings.enableIrisAgent')} hint={t('settings.enableIrisAgentHint')}>
          <ToggleSwitch
            checked={settings?.experimental.irisAgent ?? false}
            onChange={(value) => void updateSettings({ experimental: { irisAgent: value } }, setError)}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup
        title={t('settings.configuredProviderProfiles')}
        action={
          <Button size="sm" variant="outline" disabled={catalog === null} onClick={() => setView({ kind: 'add' })}>
            <Plus />
            {t('settings.addProvider')}
          </Button>
        }
      >
        {catalog === null && <EmptyRow>{t('settings.loadingProviders')}</EmptyRow>}
        {catalog !== null && profiles.length === 0 && <EmptyRow>{t('settings.noConfiguredProviderProfiles')}</EmptyRow>}
        {profiles.map((item) => {
          const template = templates.find((candidate) => candidate.id === item.templateId);
          return (
            <ListRow
              key={item.id}
              leading={
                <span className="flex h-8 w-8 items-center justify-center rounded-md bg-muted text-muted-foreground">
                  <Server className="h-4 w-4" />
                </span>
              }
              heading={item.name}
              subtitle={`${template?.name ?? t('settings.provider')} · ${t('settings.modelCount', { count: item.models?.length ?? 0 })}`}
              onClick={() => setView({ kind: 'profile', id: item.id })}
              trailing={
                <>
                  <StatusPill
                    className={item.hasCredential
                      ? 'bg-rp-pine/20 text-[var(--rp-pine)]'
                      : 'bg-rp-gold/20 text-[var(--rp-gold)]'}
                  >
                    {item.hasCredential ? t('settings.credentialSaved') : t('settings.credentialMissing')}
                  </StatusPill>
                  <ChevronRight className="ml-1 h-4 w-4 text-muted-foreground" />
                </>
              }
            />
          );
        })}
      </SettingGroup>

      <SettingGroup title={t('settings.jtpTools')} description={t('settings.jtpToolsHint')}>
        <div className="grid sm:grid-cols-2">
          {tools.map((tool) => (
            <label
              key={tool.id}
              className="flex cursor-pointer items-center justify-between gap-3 border-subtle px-4 py-2.5 odd:sm:border-r [&:not(:nth-last-child(-n+2))]:border-b"
            >
              <span className="min-w-0">
                <span className="block truncate text-[13px] text-foreground">{tool.title}</span>
                <span className="block truncate font-mono text-[11px] text-muted-foreground">{tool.id}</span>
              </span>
              <ToggleSwitch
                label={tool.title}
                checked={tool.enabled}
                onChange={(value) => void updateSettings({ experimental: { jtpTools: { [tool.id]: value } } }, setError)}
              />
            </label>
          ))}
        </div>
      </SettingGroup>
    </div>
  );
}

function BackLink({ onClick }: { onClick: () => void }): JSX.Element {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      className="-ml-1 mb-4 inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowLeft className="h-3.5 w-3.5" />
      {t('settings.backToProviders')}
    </button>
  );
}
