/**
 * Guards the software-prompt protocol version (issue: 实现提示词的版本管理).
 *
 * If this file fails after you edited SOFTWARE_PROMPT_TEMPLATE:
 *   1. bump SOFTWARE_PROMPT_VERSION by exactly 1;
 *   2. add a SOFTWARE_PROMPT_CHANGELOG entry at the top with the new `sha`
 *      (printed in the failure), the first app version shipping it (`minApp`)
 *      and an en/zh summary;
 *   3. keep the previous entries as they are.
 * Without the bump, an older Iris would see the new text as "same version,
 * different body" and every build would fight over the entry files.
 */
import { describe, expect, it } from 'vitest';
import {
  LEGACY_SOFTWARE_PROMPT_HASHES,
  SOFTWARE_PROMPT_CHANGELOG,
  SOFTWARE_PROMPT_TEMPLATE,
  SOFTWARE_PROMPT_VERSION,
} from './iris-templates';
import { softwarePromptSha } from './software-prompt';

describe('software prompt protocol version', () => {
  it('pins the template body to the current version (bump the version when the text changes)', () => {
    const latest = SOFTWARE_PROMPT_CHANGELOG[0];
    expect(latest?.version).toBe(SOFTWARE_PROMPT_VERSION);
    expect(
      softwarePromptSha(SOFTWARE_PROMPT_TEMPLATE),
      `SOFTWARE_PROMPT_TEMPLATE changed: bump SOFTWARE_PROMPT_VERSION to ${SOFTWARE_PROMPT_VERSION + 1} and add a changelog entry with sha "${softwarePromptSha(SOFTWARE_PROMPT_TEMPLATE)}"`,
    ).toBe(latest?.sha);
  });

  it('keeps a strictly descending, gap-free changelog with complete entries', () => {
    const versions = SOFTWARE_PROMPT_CHANGELOG.map((release) => release.version);
    expect(versions).toEqual(
      Array.from({ length: SOFTWARE_PROMPT_VERSION }, (_, index) => SOFTWARE_PROMPT_VERSION - index),
    );
    for (const release of SOFTWARE_PROMPT_CHANGELOG) {
      expect(release.sha).toMatch(/^[0-9a-f]{12}$/);
      expect(release.minApp).toMatch(/^\d+\.\d+\.\d+/);
      expect(release.summary.en.trim()).not.toBe('');
      expect(release.summary.zh.trim()).not.toBe('');
    }
    expect(new Set(SOFTWARE_PROMPT_CHANGELOG.map((release) => release.sha)).size)
      .toBe(SOFTWARE_PROMPT_CHANGELOG.length);
  });

  it('never lists a versioned body as unversioned legacy', () => {
    for (const release of SOFTWARE_PROMPT_CHANGELOG) {
      expect(Object.keys(LEGACY_SOFTWARE_PROMPT_HASHES)).not.toContain(release.sha);
    }
    for (const sha of Object.keys(LEGACY_SOFTWARE_PROMPT_HASHES)) {
      expect(sha).toMatch(/^[0-9a-f]{12}$/);
    }
  });
});
