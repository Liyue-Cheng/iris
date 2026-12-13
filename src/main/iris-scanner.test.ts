/**
 * Scanner unit tests against fixtures/sample-project — the layout-v2
 * projection rules, pinned:
 *   .iris/default/ + flat peer workspaces / types only at a workspace root /
 *   every folder below a type is a section (never re-typed, never a
 *   workspace) / legacy layout refused / frontmatter tolerance.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { join, resolve } from 'node:path';
import { scanProject, scanRawTree, parseFrontmatter, detectLayout } from './iris-scanner';
import type { IrisScanResult, IrisWorkspace } from '@shared/types';
import { createTempDataDir, removeTempDataDir } from './persistence';

const FIXTURE = resolve(__dirname, '../../fixtures/sample-project');

function byPath(scan: IrisScanResult, rel: string): IrisWorkspace | undefined {
  return scan.workspaces.find((ws) => ws.path === rel);
}

function defaultWs(scan: IrisScanResult): IrisWorkspace {
  const ws = scan.workspaces[0];
  if (!ws?.isDefault) throw new Error('default workspace missing');
  return ws;
}

async function writeDoc(root: string, rel: string, text = '# doc\n'): Promise<void> {
  await fs.mkdir(join(root, rel, '..'), { recursive: true });
  await fs.writeFile(join(root, rel), text, 'utf8');
}

describe('scanProject on the sample fixture', () => {
  it('lists the default workspace first and every peer flat beside it', async () => {
    const result = await scanProject(FIXTURE);
    expect(result.hasIris).toBe(true);
    expect(result.layoutError).toBeNull();
    expect(result.workspaces.map((ws) => [ws.path, ws.isDefault])).toEqual([
      ['.iris/default', true],
      ['.iris/spike-auth', false],
      ['.iris/spike-cache', false],
    ]);
    // the default workspace displays the project name
    expect(defaultWs(result).name).toBe('sample-project');
    expect(result.workspaces).not.toContainEqual(expect.objectContaining({ children: expect.anything() }));
  });

  it('keeps sub-directories of a type folder as sections of the same type', async () => {
    const scan = await scanProject(FIXTURE);
    const weekly = defaultWs(scan).docs.find((d) => d.path === '.iris/default/report/2026-q2/weekly-23.md');
    expect(weekly).toMatchObject({ type: 'report', workspacePath: '.iris/default', sectionPath: '2026-q2' });

    const root = defaultWs(scan).docs.find((d) => d.path === '.iris/default/status/architecture.md');
    expect(root?.sectionPath).toBe('');
    expect(new Set(defaultWs(scan).docs.map((d) => d.type))).toEqual(
      new Set(['status', 'issue', 'report', 'misc']),
    );
  });

  it('assigns peer workspace docs only to that workspace', async () => {
    const scan = await scanProject(FIXTURE);
    const spike = byPath(scan, '.iris/spike-auth')!;
    expect(spike.docs.map((d) => d.path)).toContain('.iris/spike-auth/issue/2026-06-10-token-expiry.md');
    expect(defaultWs(scan).docs.some((d) => !d.path.startsWith('.iris/default/'))).toBe(false);

    const cache = byPath(scan, '.iris/spike-cache')!;
    expect(cache.docs.find((doc) => doc.name === 'conclusion.md')?.type).toBe('status');
  });

  it('passes soft status values through verbatim', async () => {
    const scan = await scanProject(FIXTURE);
    const deviant = defaultWs(scan).docs.find(
      (d) => d.path === '.iris/default/issue/2026-06-09-upstream-dependency.md',
    )!;
    expect(deviant.status).toBe('等待外部依赖');
  });

  it('degrades broken frontmatter without crashing or hiding the doc', async () => {
    const scan = await scanProject(FIXTURE);
    const broken = defaultWs(scan).docs.find((d) => d.path === '.iris/default/issue/broken-frontmatter.md')!;
    expect(broken.frontmatterBroken).toBe(true);
    expect(broken.frontmatter).toBeNull();
    expect(broken.title).toBeNull();
  });

  it('ignores non-md files and loose workspace-root files in the lens model', async () => {
    const scan = await scanProject(FIXTURE);
    const allDocs = scan.workspaces.flatMap((ws) => ws.docs.map((d) => d.path));
    expect(allDocs.some((p) => p.endsWith('.txt'))).toBe(false);
    expect(allDocs).not.toContain('.iris/spike-auth/index.md');
  });

  it('projects body todos while preserving legacy metadata in raw frontmatter', async () => {
    const scan = await scanProject(FIXTURE);
    const docs = defaultWs(scan).docs;
    const auth = docs.find((d) => d.path === '.iris/default/issue/2026-06-10-auth-refactor.md')!;
    expect(auth.frontmatter?.labels).toEqual(['auth', 'refactor']);
    expect(auth.todos.map((t) => [t.text, t.checked])).toEqual([
      ['现状梳理', true],
      ['策略表接口设计', false],
      ['迁移现有三种格式', false],
    ]);

    const edge = docs.find((d) => d.path === '.iris/default/issue/2026-06-12-todo-edge-cases.md')!;
    expect(edge.frontmatter?.labels).toBe('单标签');
    expect(edge.todos.map((t) => t.text)).toEqual(['普通未勾选项', '已勾选项', '有序列表任务', '嵌套任务']);
  });

  it('reports hasIris=false gracefully for a project without .iris/', async () => {
    const result = await scanProject(resolve(__dirname, '../../src'));
    expect(result).toMatchObject({ hasIris: false, workspaces: [], layoutError: null });
  });
});

describe('layout v2 grammar', () => {
  let temp: string | null = null;

  afterEach(async () => {
    if (temp) await removeTempDataDir(temp).catch(() => {});
    temp = null;
  });

  it('never re-types or promotes a section, whatever its name', async () => {
    temp = await createTempDataDir('iris-scanner-sections-');
    await writeDoc(temp, '.iris/default/issue/report/a.md');
    await writeDoc(temp, '.iris/default/issue/auth/status/b.md');
    await writeDoc(temp, '.iris/default/issue/auth/login/c.md');

    const scan = await scanProject(temp);
    expect(scan.workspaces).toHaveLength(1);
    expect(defaultWs(scan).docs.map((d) => [d.path, d.type, d.sectionPath])).toEqual([
      ['.iris/default/issue/auth/login/c.md', 'issue', 'auth/login'],
      ['.iris/default/issue/auth/status/b.md', 'issue', 'auth/status'],
      ['.iris/default/issue/report/a.md', 'issue', 'report'],
    ]);
  });

  it('lists empty section folders but never hidden or asset folders', async () => {
    temp = await createTempDataDir('iris-scanner-empty-sections-');
    await writeDoc(temp, '.iris/default/issue/auth/a.md');
    await writeDoc(temp, '.iris/default/issue/a.md');
    await fs.mkdir(join(temp, '.iris/default/issue/empty/nested'), { recursive: true });
    await fs.mkdir(join(temp, '.iris/default/issue/a.assets'), { recursive: true });
    await fs.mkdir(join(temp, '.iris/default/issue/.stage'), { recursive: true });
    await fs.mkdir(join(temp, '.iris/default/report/2026'), { recursive: true });

    const scan = await scanProject(temp);
    expect(defaultWs(scan).sections).toEqual([
      { type: 'issue', path: 'auth', rank: null },
      { type: 'issue', path: 'empty', rank: null },
      { type: 'issue', path: 'empty/nested', rank: null },
      { type: 'report', path: '2026', rank: null },
    ]);
  });

  it('does not discover workspaces below a peer or inside a type folder', async () => {
    temp = await createTempDataDir('iris-scanner-flat-');
    await writeDoc(temp, '.iris/default/status/s.md');
    await writeDoc(temp, '.iris/peer/issue/p.md');
    await writeDoc(temp, '.iris/peer/nested/issue/n.md');
    await writeDoc(temp, '.iris/default/report/inner/status/x.md');
    await fs.mkdir(join(temp, '.iris', 'ordinary'), { recursive: true });

    const scan = await scanProject(temp);
    expect(scan.workspaces.map((ws) => ws.path)).toEqual(['.iris/default', '.iris/peer']);
    expect(byPath(scan, '.iris/peer')!.docs.map((d) => d.path)).toEqual(['.iris/peer/issue/p.md']);
    expect(defaultWs(scan).docs.find((d) => d.name === 'x.md')).toMatchObject({
      type: 'report',
      sectionPath: 'inner/status',
    });
  });

  it('shows the default workspace even without typed folders, but not an empty peer', async () => {
    temp = await createTempDataDir('iris-scanner-empty-');
    await fs.mkdir(join(temp, '.iris', 'default'), { recursive: true });
    await fs.mkdir(join(temp, '.iris', 'bare'), { recursive: true });

    const scan = await scanProject(temp);
    expect(scan.workspaces.map((ws) => ws.path)).toEqual(['.iris/default']);
  });

  it('ignores hidden directories and reserved names as peers', async () => {
    temp = await createTempDataDir('iris-scanner-reserved-');
    await writeDoc(temp, '.iris/default/issue/.stage/hidden.md');
    await writeDoc(temp, '.iris/default/issue/kept.md');
    await writeDoc(temp, '.iris/.trash/issue/t.md');

    const scan = await scanProject(temp);
    expect(scan.workspaces.map((ws) => ws.path)).toEqual(['.iris/default']);
    expect(defaultWs(scan).docs.map((d) => d.path)).toEqual(['.iris/default/issue/kept.md']);
  });

  it('refuses the legacy layout with InvalidLayout and no partial projection', async () => {
    temp = await createTempDataDir('iris-scanner-legacy-');
    await writeDoc(temp, '.iris/issue/old.md');
    await writeDoc(temp, '.iris/spike/issue/s.md');
    const before = await fs.readdir(join(temp, '.iris'));

    const scan = await scanProject(temp);
    expect(scan.hasIris).toBe(true);
    expect(scan.workspaces).toEqual([]);
    expect(scan.layoutError).toMatchObject({ code: 'InvalidLayout' });
    expect(scan.layoutError?.message).toContain('Unsupported .iris layout');
    expect(await fs.readdir(join(temp, '.iris'))).toEqual(before);
    expect(await detectLayout(temp)).toBe('invalid');
  });

  it('refuses a mixed layout and a case-variant default folder', async () => {
    temp = await createTempDataDir('iris-scanner-mixed-');
    await writeDoc(temp, '.iris/issue/old.md');
    await writeDoc(temp, '.iris/default/issue/new.md');
    expect((await scanProject(temp)).layoutError).toMatchObject({ code: 'InvalidLayout' });

    await fs.rm(join(temp, '.iris'), { recursive: true });
    await writeDoc(temp, '.iris/Default/issue/new.md');
    expect((await scanProject(temp)).layoutError).toMatchObject({ code: 'InvalidLayout' });
  });

  it('treats .iris/ without a default workspace as uninitialized', async () => {
    temp = await createTempDataDir('iris-scanner-uninit-');
    await fs.mkdir(join(temp, '.iris'), { recursive: true });
    await fs.writeFile(join(temp, '.iris', 'settings.json'), '{"version":1}\n');
    const scan = await scanProject(temp);
    expect(scan).toMatchObject({ hasIris: false, layoutError: null, workspaces: [] });
  });

  it('projects quick-access.txt per workspace root', async () => {
    temp = await createTempDataDir('iris-scanner-external-');
    await fs.mkdir(join(temp, '.iris', 'default', 'issue'), { recursive: true });
    await fs.mkdir(join(temp, '.iris', 'peer', 'status'), { recursive: true });
    await fs.writeFile(join(temp, 'target.txt'), 'target', 'utf8');
    await fs.writeFile(join(temp, '.iris', 'default', 'quick-access.txt'), 'target.txt\n', 'utf8');

    const scan = await scanProject(temp);
    expect(defaultWs(scan).quickAccess.entries).toEqual([
      expect.objectContaining({ name: 'target.txt', kind: 'file', exists: true }),
    ]);
    expect(byPath(scan, '.iris/peer')!.quickAccess.entries).toEqual([]);
  });
});

describe('scan content cache', () => {
  let root: string | null = null;
  afterEach(async () => {
    if (root) await removeTempDataDir(root).catch(() => {});
    root = null;
  });

  it('re-reads a document whose content changed and drops one that was removed', async () => {
    root = await createTempDataDir('iris-scan-cache-');
    await writeDoc(root, '.iris/default/issue/a.md', '---\ntitle: First\n---\n');
    await writeDoc(root, '.iris/default/issue/b.md', '# b\n');
    const first = defaultWs(await scanProject(root));
    expect(first.docs.find((d) => d.name === 'a.md')?.title).toBe('First');

    await writeDoc(root, '.iris/default/issue/a.md', '---\ntitle: Second title\n---\n- [ ] new todo\n');
    await fs.rm(join(root, '.iris/default/issue/b.md'));
    const second = defaultWs(await scanProject(root));
    const a = second.docs.find((d) => d.name === 'a.md');
    expect(a?.title).toBe('Second title');
    expect(a?.todos).toHaveLength(1);
    expect(second.docs.map((d) => d.name)).toEqual(['a.md']);
  });

  it('keeps a moved document metadata and reports its new section', async () => {
    root = await createTempDataDir('iris-scan-cache-');
    await writeDoc(root, '.iris/default/issue/a.md', '---\ntitle: Moved\n---\n');
    await scanProject(root);
    await fs.mkdir(join(root, '.iris/default/issue/auth'), { recursive: true });
    await fs.rename(join(root, '.iris/default/issue/a.md'), join(root, '.iris/default/issue/auth/a.md'));
    const ws = defaultWs(await scanProject(root));
    expect(ws.docs.map((d) => [d.path, d.sectionPath, d.title])).toEqual([
      ['.iris/default/issue/auth/a.md', 'auth', 'Moved'],
    ]);
  });
});

describe('scanRawTree', () => {
  it('includes filesystem modification times for folders and ordinary files', async () => {
    const tree = await scanRawTree(FIXTURE);
    const iris = tree?.children?.find((node) => node.name === '.iris');
    const def = iris?.children?.find((node) => node.name === 'default');
    const misc = def?.children?.find((node) => node.name === 'misc');
    const file = misc?.children?.find((node) => node.name === 'not-markdown.txt');
    expect(iris?.mtimeMs).toBe((await fs.stat(join(FIXTURE, '.iris'))).mtimeMs);
    expect(file?.mtimeMs).toBe(
      (await fs.stat(join(FIXTURE, '.iris', 'default', 'misc', 'not-markdown.txt'))).mtimeMs,
    );
  });

  it('exposes everything, including non-md files', async () => {
    const tree = await scanRawTree(FIXTURE);
    expect(tree).not.toBeNull();
    const flat: string[] = [];
    const walk = (n: NonNullable<typeof tree>): void => {
      flat.push(n.path);
      n.children?.forEach(walk);
    };
    walk(tree!);
    expect(flat).toContain('.iris/default/misc/not-markdown.txt');
    expect(flat).toContain('.iris/spike-auth/index.md');
  });
});

describe('parseFrontmatter', () => {
  it('absent frontmatter → null, not broken', () => {
    expect(parseFrontmatter('# just a doc\n')).toEqual({ frontmatter: null, broken: false });
  });
  it('valid frontmatter → parsed', () => {
    const r = parseFrontmatter('---\ntitle: hi\n---\nbody');
    expect(r.broken).toBe(false);
    expect(r.frontmatter).toEqual({ title: 'hi' });
  });
  it('broken YAML → broken flag, no throw', () => {
    const r = parseFrontmatter('---\ntitle: [oops\n  {{\n---\nbody');
    expect(r.broken).toBe(true);
    expect(r.frontmatter).toBeNull();
  });
  it('reads a BOM-prefixed block instead of ignoring it', () => {
    const r = parseFrontmatter('﻿---\ntitle: hi\nstatus: Todo\n---\nbody');
    expect(r.broken).toBe(false);
    expect(r.frontmatter).toEqual({ title: 'hi', status: 'Todo' });
  });
  it('reads fence lines padded with blanks', () => {
    const r = parseFrontmatter('---  \ntitle: hi\n--- \nbody');
    expect(r.broken).toBe(false);
    expect(r.frontmatter).toEqual({ title: 'hi' });
  });
  it('reports a header with no closing fence as broken instead of silently ignoring it', () => {
    const r = parseFrontmatter('---\ntitle: hi\nstatus: Todo\n');
    expect(r.broken).toBe(true);
    expect(r.frontmatter).toBeNull();
  });
});

describe('companion asset isolation', () => {
  let temp: string | null = null;

  afterEach(async () => {
    if (temp) await removeTempDataDir(temp).catch(() => {});
    temp = null;
  });

  it('does not scan Markdown or nested typed folders below a .assets directory', async () => {
    temp = await createTempDataDir('iris-scanner-assets-');
    const issue = join(temp, '.iris', 'default', 'issue');
    await fs.mkdir(join(issue, 'owner.assets', 'issue'), { recursive: true });
    await fs.writeFile(join(issue, 'owner.md'), '# owner\n', 'utf8');
    await fs.writeFile(join(issue, 'owner.assets', 'attachment.md'), '# file\n', 'utf8');
    await fs.writeFile(join(issue, 'owner.assets', 'issue', 'fake.md'), '# fake\n', 'utf8');

    const scan = await scanProject(temp);
    expect(defaultWs(scan).docs.map((doc) => doc.path)).toEqual(['.iris/default/issue/owner.md']);

    const raw = await scanRawTree(temp);
    const paths: string[] = [];
    const walk = (node: NonNullable<typeof raw>): void => {
      paths.push(node.path);
      node.children?.forEach(walk);
    };
    walk(raw!);
    expect(paths).toContain('.iris/default/issue/owner.assets/attachment.md');
  });
});

describe('atomic-write residue isolation', () => {
  let temp: string | null = null;

  afterEach(async () => {
    if (temp) await removeTempDataDir(temp).catch(() => {});
    temp = null;
  });

  it('does not project an interrupted Markdown temp file as a business document', async () => {
    temp = await createTempDataDir('iris-scanner-temp-');
    const issueDir = join(temp, '.iris', 'default', 'issue');
    await fs.mkdir(issueDir, { recursive: true });
    await fs.writeFile(join(issueDir, 'kept.md'), '# kept\n', 'utf8');
    await fs.writeFile(
      join(issueDir, 'interrupted.md.123.01234567-89ab-cdef-0123-456789abcdef.tmp'),
      '# incomplete\n',
      'utf8',
    );

    const scan = await scanProject(temp);
    expect(defaultWs(scan).docs.map((doc) => doc.path)).toEqual(['.iris/default/issue/kept.md']);
  });
});
