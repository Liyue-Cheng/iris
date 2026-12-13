/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest';
import type { SoftwarePromptState } from '@shared/types';

vi.mock('@renderer/i18n', () => ({
  rendererI18n: { resolvedLanguage: 'en-US', language: 'en-US' },
  translate: (key: string, values?: Record<string, unknown>) =>
    values ? `${key}${JSON.stringify(values)}` : key,
}));

const {
  compatibilityMessage,
  hasPendingPromptChanges,
  promptSyncConfirmMessage,
  triagePromptState,
} = await import('./prompt-triage');

function state(overrides: Partial<SoftwarePromptState> = {}): SoftwarePromptState {
  return {
    softwareText: '',
    guideProtocols: [
      {
        id: 'settings', path: '.iris/settings-protocol.md', version: 1, diskVersion: 1, state: 'ok',
        revision: 'current', diskText: '', standardText: '', changelog: [], error: null,
      },
      {
        id: 'document-operations', path: '.iris/document-operations-protocol.md', version: 1, diskVersion: 1,
        state: 'ok', revision: 'current', diskText: '', standardText: '', changelog: [], error: null,
      },
    ],
    software: { version: 2, changelog: [] },
    compatibility: {
      settingsVersion: { disk: 1, supported: 1 },
      layoutVersion: { disk: 2, supported: 2 },
      softwarePrompt: { disk: 2, supported: 2, writtenBy: null },
      requiresNewerApp: false,
    },
    pendingSettingsInit: false,
    entries: [],
    availableEntries: [],
    project: { state: 'synced', text: '', conflicts: [], entries: [], error: null },
    ...overrides,
  };
}

describe('prompt triage', () => {
  it('warns about future settings protocols independently of entry synchronization', () => {
    const model = state();
    const [settings, docops] = model.guideProtocols;
    settings!.state = 'newer';
    settings!.diskVersion = 4;
    expect(compatibilityMessage(model)).toContain('settings.compatNewerProtocol');
    expect(hasPendingPromptChanges(model)).toBe(false);
    settings!.state = 'modified';
    expect(compatibilityMessage(model)).toBeNull();
    docops!.state = 'newer';
    expect(compatibilityMessage(model)).toContain('settings.compatNewerProtocol');
    docops!.state = 'ok';
    expect(compatibilityMessage(model)).toBeNull();
    expect(hasPendingPromptChanges(model)).toBe(false);
  });

  it('lists every write for confirmation and keeps newer entries out of it', () => {
    const triage = triagePromptState(state({
      entries: [
        { path: 'AGENTS.md', isStandard: true, state: 'outdated', diskVersion: 1 },
        { path: 'CLAUDE.md', isStandard: false, state: 'newer', diskVersion: 3 },
        { path: 'GEMINI.md', isStandard: false, state: 'modified', diskVersion: 2 },
        { path: '.cursorrules', isStandard: false, state: 'ok', diskVersion: 2 },
      ],
      project: {
        state: 'drifted',
        text: 'x',
        conflicts: [],
        error: null,
        entries: [
          { path: 'AGENTS.md', isStandard: true, state: 'synced', text: 'x', error: null },
          { path: 'CLAUDE.md', isStandard: false, state: 'missing', text: null, error: null },
          { path: 'GEMINI.md', isStandard: false, state: 'synced', text: 'x', error: null },
          { path: '.cursorrules', isStandard: false, state: 'drifted', text: 'y', error: null },
        ],
      },
    }));
    expect(triage.newer).toEqual(['CLAUDE.md']);
    expect(triage.pending.map((item) => item.path)).toEqual([
      'AGENTS.md',
      'CLAUDE.md',
      'GEMINI.md',
      '.cursorrules',
    ]);
    // An upgrade is listed like any other write: nothing is applied silently.
    expect(triage.pending[0]?.reasons).toEqual(['settings.reasonUpgrade{"from":"v1","to":"v2"}']);
    // A newer software block is never listed; only its project layer is.
    expect(triage.pending[1]?.reasons).toEqual(['settings.projectReason.missing']);
    expect(triagePromptState(state(), 'AGENTS.md').pending).toEqual([]);
  });

  it('reports a pending settings initialization as a confirmable change', () => {
    const pending = state({ pendingSettingsInit: true });
    expect(hasPendingPromptChanges(state())).toBe(false);
    expect(hasPendingPromptChanges(pending)).toBe(true);
    expect(promptSyncConfirmMessage(pending)).toContain('settings.pendingSettingsInit');
  });

  it('explains a newer project only when this build is behind', () => {
    expect(compatibilityMessage(state())).toBeNull();
    const message = compatibilityMessage(state({
      compatibility: {
        settingsVersion: { disk: 1, supported: 1 },
        layoutVersion: { disk: 2, supported: 2 },
        softwarePrompt: { disk: 3, supported: 2, writtenBy: '0.2.0' },
        requiresNewerApp: true,
      },
    }));
    expect(message).toContain('settings.compatNewerPrompt');
    expect(message).toContain('"disk":3');
    expect(message).toContain('settings.compatUpdateHint');
  });
});
