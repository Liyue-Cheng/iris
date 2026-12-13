/**
 * Pure prompt-version triage for the renderer (issue: 实现提示词的版本管理).
 * Kept free of stores/IPC so settings and the open-time flow share it.
 * Every entry-file write is user-confirmed. The standalone guide is separate.
 */
import { translate } from '@renderer/i18n';
import type {
  SoftwareBlockStateUi,
  SoftwareEntryStatus,
  SoftwarePromptState,
} from '@shared/types';

// ── Prompt version triage (issue: 实现提示词的版本管理) ─────────────────
//
// Nothing here writes. Every entry that a sync would change is listed in
// `pending` with human-readable reasons, so the user confirms each write;
// entries owned by a newer Iris are only reported in `newer`.

export interface PromptTriageItem {
  path: string;
  reasons: string[];
}

export interface PromptTriage {
  pending: PromptTriageItem[];
  newer: string[];
}

const SOFTWARE_LABEL_KEYS: Record<SoftwareBlockStateUi, string> = {
  ok: 'settings.stateOk',
  outdated: 'settings.stateOutdated',
  newer: 'settings.stateNewer',
  mismatch: 'settings.stateMismatch',
  modified: 'settings.stateModified',
  malformed: 'settings.stateMalformed',
  missing: 'settings.stateMissing',
  duplicate: 'settings.stateDuplicate',
  'write-failed': 'settings.stateWriteFailed',
  'no-entry': 'settings.stateNoEntry',
};

function softwareReason(entry: SoftwareEntryStatus, current: number): string {
  if (entry.state === 'outdated') {
    return translate('settings.reasonUpgrade', {
      from: entry.diskVersion ? `v${entry.diskVersion}` : translate('settings.promptUpgradedLegacy'),
      to: `v${current}`,
    });
  }
  return translate(SOFTWARE_LABEL_KEYS[entry.state]);
}

/** Classify entries; `only` limits the triage to one entry (per-entry sync). */
export function triagePromptState(state: SoftwarePromptState, only?: string): PromptTriage {
  const triage: PromptTriage = { pending: [], newer: [] };
  for (const entry of state.entries) {
    if (only !== undefined && entry.path !== only) continue;
    const project = state.project.entries.find((item) => item.path === entry.path);
    const reasons: string[] = [];
    if (entry.state === 'newer') triage.newer.push(entry.path);
    else if (entry.state !== 'ok') reasons.push(softwareReason(entry, state.software.version));
    if (project && project.state !== 'synced') {
      reasons.push(translate(`settings.projectReason.${project.state}`));
    }
    if (reasons.length > 0) triage.pending.push({ path: entry.path, reasons });
  }
  return triage;
}

/** Whether a confirmed sync would change anything at all. */
export function hasPendingPromptChanges(state: SoftwarePromptState, only?: string): boolean {
  return state.pendingSettingsInit || triagePromptState(state, only).pending.length > 0;
}

/** Text for the confirmation dialog listing every write a sync would make. */
export function promptSyncConfirmMessage(state: SoftwarePromptState, only?: string): string {
  const triage = triagePromptState(state, only);
  const lines = triage.pending.map((item) => `• ${item.path}: ${item.reasons.join(', ')}`);
  if (state.pendingSettingsInit) lines.unshift(`• ${translate('settings.pendingSettingsInit')}`);
  const parts = [translate('settings.syncRequiredMessage', { files: lines.join('\n') })];
  if (triage.newer.length > 0) {
    parts.push(translate('settings.syncSkipsNewer', { files: triage.newer.join(', ') }));
  }
  return parts.join('\n\n');
}

/** Compose the "update Iris" message, or null when this build understands everything. */
export function compatibilityMessage(state: SoftwarePromptState): string | null {
  const { compatibility } = state;
  const newerGuides = state.guideProtocols.filter((guide) => guide.state === 'newer');
  if (!compatibility.requiresNewerApp && newerGuides.length === 0
    && !state.entries.some((entry) => entry.state === 'newer')) {
    return null;
  }
  const lines: string[] = [];
  for (const guide of newerGuides) {
    lines.push(translate('settings.compatNewerProtocol', {
      path: guide.path,
      disk: guide.diskVersion,
      current: guide.version,
    }));
  }
  const prompt = compatibility.softwarePrompt;
  if ((prompt.disk ?? 0) > prompt.supported) {
    lines.push(translate('settings.compatNewerPrompt', {
      disk: prompt.disk,
      current: prompt.supported,
      writtenBy: prompt.writtenBy
        ? translate('settings.compatWrittenBy', { version: prompt.writtenBy })
        : '',
    }));
  }
  if ((compatibility.settingsVersion.disk ?? 0) > compatibility.settingsVersion.supported) {
    lines.push(translate('settings.compatNewerSettings', {
      disk: compatibility.settingsVersion.disk,
      current: compatibility.settingsVersion.supported,
    }));
  }
  if ((compatibility.layoutVersion.disk ?? 0) > compatibility.layoutVersion.supported) {
    lines.push(translate('settings.compatNewerLayout', {
      disk: compatibility.layoutVersion.disk,
      current: compatibility.layoutVersion.supported,
    }));
  }
  lines.push(translate('settings.compatUpdateHint'));
  return lines.join('\n\n');
}
