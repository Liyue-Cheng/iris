import { describe, expect, it } from 'vitest';
import { ISSUE_STATUSES, REPORT_STATUSES } from '@shared/document-status';
import { SOFTWARE_PROMPT_TEMPLATE, SOFTWARE_PROMPT_VERSION } from './iris-templates';
import {
  buildSoftwareBlock,
  classifySoftwareBlock,
  docSkeleton,
  parseProjectBlock,
  parseProjectBlocks,
  parseSoftwareBlock,
  upsertProjectBlock,
  softwarePromptSha,
  upsertSoftwareBlock,
  type SoftwarePromptBuild,
} from './software-prompt';

describe('software prompt block', () => {
  const v1: SoftwarePromptBuild = { version: 1, body: 'Rule one.' };
  const v2: SoftwarePromptBuild = { version: 2, body: 'Rule one.\nRule two.' };

  it('builds a block stamped with the protocol version and body sha', () => {
    const block = buildSoftwareBlock();
    expect(block.startsWith(
      `<iris-software version="${SOFTWARE_PROMPT_VERSION}" sha="${softwarePromptSha(SOFTWARE_PROMPT_TEMPLATE)}">\n`,
    )).toBe(true);
    const parsed = parseSoftwareBlock(block);
    expect(parsed?.body).toContain('## 1. Workspaces and Directory Structure');
    expect(parsed?.attrs.version).toBe(String(SOFTWARE_PROMPT_VERSION));
    expect(classifySoftwareBlock(block)).toEqual({ state: 'ok', diskVersion: SOFTWARE_PROMPT_VERSION });
  });

  it('distinguishes older, newer, hand-edited and mismatched blocks', () => {
    expect(classifySoftwareBlock(buildSoftwareBlock(v1), v2)).toEqual({ state: 'outdated', diskVersion: 1 });
    expect(classifySoftwareBlock(buildSoftwareBlock(v2), v1)).toEqual({ state: 'newer', diskVersion: 2 });
    const edited = buildSoftwareBlock(v1).replace('Rule one.', 'Rule uno.');
    expect(classifySoftwareBlock(edited, v1)).toEqual({ state: 'modified', diskVersion: 1 });
    // A newer block wins even when edited: an older build must not touch it.
    expect(classifySoftwareBlock(buildSoftwareBlock(v2).replace('two', 'deux'), v1).state).toBe('newer');
    const sameVersionOtherBody = buildSoftwareBlock({ version: 1, body: 'Different rule.' });
    expect(classifySoftwareBlock(sameVersionOtherBody, v1)).toEqual({ state: 'mismatch', diskVersion: 1 });
    expect(classifySoftwareBlock('# prose\n')).toEqual({ state: 'missing', diskVersion: null });
  });

  it('treats unstamped blocks as legacy: pristine bodies upgrade, others are hand edits', () => {
    const unstamped = `<iris-software>\n${SOFTWARE_PROMPT_TEMPLATE}\n</iris-software>\n`;
    expect(classifySoftwareBlock(unstamped)).toEqual({ state: 'outdated', diskVersion: 0 });
    expect(classifySoftwareBlock('<iris-software>\nold body\n</iris-software>\n'))
      .toEqual({ state: 'modified', diskVersion: 0 });
    // The obsolete attribute scheme is legacy too, and is rewritten on upsert.
    const legacyAttrs = buildSoftwareBlock().replace(
      /<iris-software [^>]+>/,
      '<iris-software version="old" protocol="2" sha="deadbeef">',
    );
    expect(classifySoftwareBlock(legacyAttrs)).toEqual({ state: 'outdated', diskVersion: 0 });
    expect(upsertSoftwareBlock(legacyAttrs).text).toBe(buildSoftwareBlock());
  });

  it('normalizes a non-canonical tag for the current body', () => {
    const reordered = buildSoftwareBlock(v1).replace(
      /<iris-software version="1" sha="([0-9a-f]+)">/,
      '<iris-software sha="$1" version="1">',
    );
    expect(classifySoftwareBlock(reordered, v1).state).toBe('outdated');
    expect(upsertSoftwareBlock(reordered, { build: v1 }).text).toBe(buildSoftwareBlock(v1));
  });

  it('never downgrades a newer block unless explicitly allowed', () => {
    const source = `# Entry\n\n${buildSoftwareBlock(v2)}`;
    expect(upsertSoftwareBlock(source, { build: v1 })).toEqual({
      text: source,
      action: 'skipped-newer',
      previousVersion: 2,
    });
    const forced = upsertSoftwareBlock(source, { build: v1, allowDowngrade: true });
    expect(forced.action).toBe('updated');
    expect(forced.text).toBe(`# Entry\n\n${buildSoftwareBlock(v1)}`);
  });

  it('upgrades an older block and reports the previous version', () => {
    const upgraded = upsertSoftwareBlock(buildSoftwareBlock(v1), { build: v2 });
    expect(upgraded).toEqual({ text: buildSoftwareBlock(v2), action: 'updated', previousVersion: 1 });
  });

  it('upserts idempotently while preserving surrounding content', () => {
    const source = '# My project\n\nhand-written\n';
    const once = upsertSoftwareBlock(source);
    expect(once.action).toBe('created');
    expect(once.text.startsWith(source)).toBe(true);
    const twice = upsertSoftwareBlock(once.text);
    expect(twice).toEqual({ text: once.text, action: 'unchanged', previousVersion: SOFTWARE_PROMPT_VERSION });

    const drifted = once.text.replace('Workspaces and Directory Structure', 'Changed by hand');
    expect(classifySoftwareBlock(drifted).state).toBe('modified');
    const restored = upsertSoftwareBlock(drifted);
    expect(restored.action).toBe('updated');
    expect(restored.text.startsWith(source)).toBe(true);
    expect(classifySoftwareBlock(restored.text).state).toBe('ok');
  });

  it('detects and removes a block mangled by a literal "`n"', () => {
    const mangled = '<iris-software>`nOld protocol text.\nMore text.`n</iris-software>\n\n';
    const source = `${mangled}${buildSoftwareBlock()}\n# Notes\n`;
    expect(classifySoftwareBlock(source).state).toBe('malformed');
    const repaired = upsertSoftwareBlock(source);
    expect(repaired.action).toBe('updated');
    expect(repaired.text).toBe(`${buildSoftwareBlock()}\n# Notes\n`);
    expect(classifySoftwareBlock(repaired.text).state).toBe('ok');
  });

  it('leaves tag mentions in prose alone', () => {
    const prose = `${buildSoftwareBlock()}\n> old pointer <iris-software>\n</iris-software>\n`;
    expect(classifySoftwareBlock(prose).state).toBe('ok');
    expect(upsertSoftwareBlock(prose)).toMatchObject({ text: prose, action: 'unchanged' });
  });
});

describe('project prompt block', () => {
  it('ignores tag-shaped prose that is not a standalone managed block', () => {
    const source = 'Do not edit `<iris-project>` blocks.\n';
    expect(parseProjectBlock(source)).toBeNull();
    expect(parseProjectBlock(upsertProjectBlock(source, 'Rule').text)?.body).toBe('Rule');
  });

  it('creates, updates, and removes the block without touching user prose', () => {
    const source = '# Entry\n\nuser prose\n';
    const created = upsertProjectBlock(source, 'First rule');
    expect(created.action).toBe('created');
    expect(parseProjectBlock(created.text)?.body).toBe('First rule');
    expect(created.text.startsWith(source)).toBe(true);

    const attributed = created.text.replace(
      '<iris-project>',
      '<iris-project path="legacy">',
    );
    const normalized = upsertProjectBlock(attributed, 'First rule');
    expect(normalized.action).toBe('updated');
    expect(normalized.text).not.toContain('path="legacy"');

    const updated = upsertProjectBlock(normalized.text, 'Second rule\r\n');
    expect(updated.action).toBe('updated');
    expect(parseProjectBlock(updated.text)?.body).toBe('Second rule');
    expect(updated.text.startsWith(source)).toBe(true);

    const removed = upsertProjectBlock(updated.text, '');
    expect(removed.action).toBe('removed');
    expect(parseProjectBlock(removed.text)).toBeNull();
    expect(removed.text).toBe(source);
  });

  it('reports duplicate blocks instead of updating only one copy', () => {
    const source = '<iris-project>\nOne\n</iris-project>\n<iris-project>\nTwo\n</iris-project>\n';
    expect(parseProjectBlocks(source).map((block) => block.body)).toEqual(['One', 'Two']);
    expect(() => upsertProjectBlock(source, 'Canonical')).toThrow('Multiple <iris-project> blocks');
  });
});

describe('software prompt invariants', () => {
  it('owns state-machine, checkbox, markdown, and static-context behavior', () => {
    expect(ISSUE_STATUSES).toEqual([
      'Todo',
      'In Progress',
      'In Review',
      'Blocked',
      'On Hold',
      'Done',
      'Canceled',
    ]);
    expect(REPORT_STATUSES).toEqual(['Active', 'Backlog']);
    for (const status of [...ISSUE_STATUSES, ...REPORT_STATUSES]) {
      expect(SOFTWARE_PROMPT_TEMPLATE).toContain(`\`${status}\``);
    }
    expect(SOFTWARE_PROMPT_TEMPLATE).toContain('as an unchecked task (`- [ ] …`)');
    expect(SOFTWARE_PROMPT_TEMPLATE).toContain('into its Todo panel');
    expect(SOFTWARE_PROMPT_TEMPLATE).toContain('`<name>.assets/artifacts.txt`');
    expect(SOFTWARE_PROMPT_TEMPLATE).toContain('`.iris/<workspace>/quick-access.txt`');
    expect(SOFTWARE_PROMPT_TEMPLATE).toContain('these paths resolve from the project root');
    expect(SOFTWARE_PROMPT_TEMPLATE).toContain('as `../../../dist/app.zip` in its body but lists it as `dist/app.zip`');
    expect(SOFTWARE_PROMPT_TEMPLATE).toContain('`.iris/settings-protocol.md`');
    expect(SOFTWARE_PROMPT_TEMPLATE).toContain('`toolbar.actions`');
    expect(SOFTWARE_PROMPT_TEMPLATE).toContain("every other setting requires the user's explicit authorization");
    expect(SOFTWARE_PROMPT_TEMPLATE).toContain('`.iris/document-operations-protocol.md`');
    expect(SOFTWARE_PROMPT_TEMPLATE).not.toContain('onRepeat');
    expect(SOFTWARE_PROMPT_TEMPLATE).not.toContain('npm run dev');
    expect(SOFTWARE_PROMPT_TEMPLATE).not.toContain('stem must be free');
    expect(SOFTWARE_PROMPT_TEMPLATE).toContain('Removing a link does not authorize deleting its target');
    expect(SOFTWARE_PROMPT_TEMPLATE).not.toContain('labels');
    expect(SOFTWARE_PROMPT_TEMPLATE).toContain('Preserve them unchanged');
    expect(SOFTWARE_PROMPT_TEMPLATE).not.toContain('iris-user');
    expect(SOFTWARE_PROMPT_TEMPLATE).not.toContain('~/.iris/CONVENTIONS.md');
    expect(SOFTWARE_PROMPT_TEMPLATE).not.toContain('git HEAD');
  });

  it('gives project guidance precedence and keeps generic agent advice out (protocol v9)', () => {
    expect(SOFTWARE_PROMPT_TEMPLATE).toContain("`<iris-project>` holds the user's guidance for this project and takes precedence");
    expect(SOFTWARE_PROMPT_TEMPLATE).not.toContain('unless it conflicts with this protocol');
    expect(SOFTWARE_PROMPT_TEMPLATE).not.toContain('Do not present an inference as a verified fact');
    expect(SOFTWARE_PROMPT_TEMPLATE).not.toMatch(/\| --- \|/);
    expect(SOFTWARE_PROMPT_TEMPLATE).not.toMatch(/Section \d/);
  });

  it('explains context delivery and requires the full focused document before any work (protocol v9)', () => {
    // Issue 不阅读issue: a CLI may hand the model only a preview of the hook
    // output. The protocol must explain why, and not let a preview count as read.
    const context = SOFTWARE_PROMPT_TEMPLATE.split('## 4. How Context Reaches You')[1]?.split('## 5.')[0];
    expect(context).toContain('`IRIS_PROJECT_ROOT`');
    expect(context).toContain('`FOCUS_DOC`');
    expect(context).toContain('`IRIS_WORKSPACE_PATH`');
    expect(context).toContain('The variables are reliable; the injection is not.');
    expect(context).toContain('obtain its full content before any analysis, answer or edit');
    expect(context).toContain('tell the user and wait for their direction');
    expect(context).toContain('a terminal opened outside Iris has neither the variables nor injected context');
    expect(context).toContain('do not infer a focus from the workspace or a likely filename');
    expect(context).not.toContain('KiB');
    expect(context).not.toContain('substantive');
  });

  it('warns that issue records are not evidence (protocol v9)', () => {
    const issues = SOFTWARE_PROMPT_TEMPLATE.split('## 6. Working on Issues')[1]?.split('## 7.')[0];
    expect(issues).toContain('marked `Done` without anyone checking the result');
    expect(issues).toContain('not as evidence of how things currently are');
    expect(issues).toContain('set its status to `In Progress` before you start');
    expect(issues).toContain('Set `Blocked`, `On Hold`, `Done` or `Canceled` only when the user asks');
  });

  it('checks the title as soon as the full focused document is available', () => {
    const operations = SOFTWARE_PROMPT_TEMPLATE.split('## 5. Document Operations')[1]?.split('## 6.')[0];
    expect(operations).toContain('When you have the full content of the focused document, check its title before doing anything else');
    expect(operations).toContain('placeholder title such as `untitled` or `未命名`');
    expect(operations).toContain("in the document's own language");
    expect(operations).toContain('Keep meaningful titles');
    expect(operations).toContain('needs no separate request');
    expect(operations).toContain('titling neither starts work on an issue nor calls for a work record');
    expect(operations).not.toContain('displayed under their filename');
  });

  it('keeps new-document skeletons aligned with the prompt', () => {
    expect(docSkeleton('issue', 'x')).toBe('---\ntitle: x\nstatus: Todo\n---\n');
    expect(docSkeleton('report', 'x')).toBe('---\ntitle: x\nstatus: Active\n---\n');
    expect(docSkeleton('status', 'x')).toBe('---\ntitle: x\nstatus: Active\n---\n');
    expect(docSkeleton('misc', 'x')).toBe('---\ntitle: x\nstatus: Active\n---\n');
  });
});
