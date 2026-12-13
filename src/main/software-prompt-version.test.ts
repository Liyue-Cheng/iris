/**
 * Guard each built-in protocol's independent release history.
 *
 * After editing a protocol template:
 *   1. bump its version by exactly 1;
 *   2. add a changelog entry at the top with the new `sha`
 *      (printed in the failure), the first app version shipping it (`minApp`)
 *      and an en/zh summary;
 *   3. keep the previous entries as they are.
 * Without the bump, an older Iris would see the new text as "same version,
 * different body" and every build would fight over the entry files.
 */
import { describe, expect, it } from 'vitest';
import {
  DOCUMENT_OPERATIONS_PROTOCOL_CHANGELOG,
  DOCUMENT_OPERATIONS_PROTOCOL_TEMPLATE,
  DOCUMENT_OPERATIONS_PROTOCOL_VERSION,
  LEGACY_SOFTWARE_PROMPT_HASHES,
  SETTINGS_PROTOCOL_CHANGELOG,
  SETTINGS_PROTOCOL_TEMPLATE,
  SETTINGS_PROTOCOL_VERSION,
  SOFTWARE_PROMPT_CHANGELOG,
  SOFTWARE_PROMPT_TEMPLATE,
  SOFTWARE_PROMPT_VERSION,
} from './iris-templates';
import { softwarePromptSha } from './software-prompt';

describe.each([
  ['software', SOFTWARE_PROMPT_VERSION, SOFTWARE_PROMPT_TEMPLATE, SOFTWARE_PROMPT_CHANGELOG],
  ['settings', SETTINGS_PROTOCOL_VERSION, SETTINGS_PROTOCOL_TEMPLATE, SETTINGS_PROTOCOL_CHANGELOG],
  ['document-operations', DOCUMENT_OPERATIONS_PROTOCOL_VERSION, DOCUMENT_OPERATIONS_PROTOCOL_TEMPLATE, DOCUMENT_OPERATIONS_PROTOCOL_CHANGELOG],
] as const)('%s protocol version', (name, version, template, history) => {
  it('pins the template body to the current version (bump the version when the text changes)', () => {
    const latest = history[0];
    expect(latest?.version).toBe(version);
    expect(softwarePromptSha(template), `${name} protocol changed. Bump its version and add a changelog entry with sha "${softwarePromptSha(template)}"`).toBe(latest?.sha);
  });

  it('keeps a strictly descending, gap-free changelog with complete entries', () => {
    const versions = history.map((release) => release.version);
    expect(versions).toEqual(
      Array.from({ length: version }, (_, index) => version - index),
    );
    for (const release of history) {
      expect(release.sha).toMatch(/^[0-9a-f]{12}$/);
      expect(release.minApp).toMatch(/^\d+\.\d+\.\d+/);
      expect(release.summary.en.trim()).not.toBe('');
      expect(release.summary.zh.trim()).not.toBe('');
    }
    expect(new Set(history.map((release) => release.sha)).size).toBe(history.length);
  });
});

describe('software prompt legacy hashes', () => {
  it('never lists a versioned body as unversioned legacy', () => {
    for (const release of SOFTWARE_PROMPT_CHANGELOG) {
      expect(Object.keys(LEGACY_SOFTWARE_PROMPT_HASHES)).not.toContain(release.sha);
    }
    for (const sha of Object.keys(LEGACY_SOFTWARE_PROMPT_HASHES)) {
      expect(sha).toMatch(/^[0-9a-f]{12}$/);
    }
  });
});
