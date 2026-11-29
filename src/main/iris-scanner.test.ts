/**
 * Scanner unit tests against fixtures/sample-project — the protocol's
 * deterministic rendering rules, pinned:
 *   name-is-type (recursive) / workspace inference / nearest-workspace
 *   ownership / workspaces-inside-report / frontmatter tolerance.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { join, resolve } from 'node:path';
import { scanProject, scanRawTree, parseFrontmatter } from './iris-scanner';
import type { IrisWorkspace } from '@shared/types';
import { createTempDataDir, removeTempDataDir } from './persistence';

const FIXTURE = resolve(__dirname, '../../fixtures/sample-project');

function byPath(ws: IrisWorkspace, rel: string): IrisWorkspace | undefined {
  if (ws.path === rel) return ws;
  for (const c of ws.children) {
    const hit = byPath(c, rel);
    if (hit) return hit;
  }
  return undefined;
}

describe('scanProject on the sample fixture', () => {
  it('finds the root workspace and infers nested workspaces (no manifest)', async () => {
    const result = await scanProject(FIXTURE);
    expect(result.hasIris).toBe(true);
    expect(result.root).not.toBeNull();
    const root = result.root!;

    expect(root.path).toBe('.iris');
    // root workspace displays the project name
    expect(root.name).toBe('sample-project');

    const childPaths = root.children.map((c) => c.path).sort();
    expect(childPaths).toEqual(['.iris/report/spike-cache', '.iris/spike-auth']);
  });

  it('types docs by the nearest typed folder, including free-form subdirs', async () => {
    const { root } = await scanProject(FIXTURE);
    const rootDocs = root!.docs;

    const weekly = rootDocs.find((d) => d.path === '.iris/report/2026-q2/weekly-23.md');
    expect(weekly).toBeDefined();
    expect(weekly!.type).toBe('report');
    expect(weekly!.workspacePath).toBe('.iris');

    const types = new Set(rootDocs.map((d) => d.type));
    expect(types).toEqual(new Set(['status', 'issue', 'report', 'misc']));
  });

  it('assigns sub-workspace docs to the sub-workspace, not the root', async () => {
    const { root } = await scanProject(FIXTURE);
    const spike = byPath(root!, '.iris/spike-auth')!;

    const spikePaths = spike.docs.map((d) => d.path);
    expect(spikePaths).toContain('.iris/spike-auth/issue/2026-06-10-token-expiry.md');

    const rootPaths = root!.docs.map((d) => d.path);
    expect(rootPaths.some((p) => p.startsWith('.iris/spike-auth/'))).toBe(false);
  });

  it('treats a workspace inside report/ as an ordinary workspace with its own document types', async () => {
    const { root } = await scanProject(FIXTURE);
    const cache = byPath(root!, '.iris/report/spike-cache')!;
    expect(cache).not.toHaveProperty('archived');
    expect(cache.docs.find((doc) => doc.name === 'conclusion.md')?.type).toBe('status');
    expect(cache.docs.map((d) => d.path)).toContain(
      '.iris/report/spike-cache/status/conclusion.md',
    );
    // and its docs do NOT leak into the root's report docs
    expect(root!.docs.some((d) => d.path.startsWith('.iris/report/spike-cache/'))).toBe(false);
  });

  it('preserves nested workspace ownership, active status and external references under report/', async () => {
    const temp = await createTempDataDir('iris-scanner-report-workspace-');
    const parentPath = '.iris/report/project';
    const childPath = `${parentPath}/child`;
    try {
      await fs.mkdir(join(temp, parentPath, 'issue'), { recursive: true });
      await fs.mkdir(join(temp, childPath, 'status'), { recursive: true });
      await fs.writeFile(join(temp, parentPath, 'issue/task.md'), '---\nstatus: Todo\n---\n- [ ] task\n');
      await fs.writeFile(join(temp, childPath, 'status/state.md'), 'current state');
      await fs.writeFile(join(temp, parentPath, 'external.txt'), './issue/task.md\n');

      const { root } = await scanProject(temp);
      const parent = byPath(root!, parentPath)!;
      const child = byPath(root!, childPath)!;
      expect(parent).not.toHaveProperty('archived');
      expect(child).not.toHaveProperty('archived');
      expect(parent.docs).toEqual([expect.objectContaining({ type: 'issue', status: 'Todo', workspacePath: parentPath })]);
      expect(child.docs).toEqual([expect.objectContaining({ type: 'status', workspacePath: childPath })]);
      expect(parent.external.entries).toEqual([expect.objectContaining({ name: 'task.md', exists: true })]);
    } finally {
      await removeTempDataDir(temp).catch(() => {});
    }
  });

  it('passes soft status values through verbatim', async () => {
    const { root } = await scanProject(FIXTURE);
    const deviant = root!.docs.find(
      (d) => d.path === '.iris/issue/2026-06-09-upstream-dependency.md',
    )!;
    expect(deviant.status).toBe('等待外部依赖');
  });

  it('degrades broken frontmatter without crashing or hiding the doc', async () => {
    const { root } = await scanProject(FIXTURE);
    const broken = root!.docs.find((d) => d.path === '.iris/issue/broken-frontmatter.md')!;
    expect(broken.frontmatterBroken).toBe(true);
    expect(broken.frontmatter).toBeNull();
    expect(broken.title).toBeNull();
  });

  it('projects external.txt only from recognized workspace roots', async () => {
    const temp = await createTempDataDir('iris-scanner-external-');
    try {
      await fs.mkdir(join(temp, '.iris', 'issue'), { recursive: true });
      await fs.mkdir(join(temp, '.iris', 'ordinary'), { recursive: true });
      await fs.writeFile(join(temp, 'target.txt'), 'target', 'utf8');
      await fs.writeFile(join(temp, '.iris', 'external.txt'), '../target.txt\n', 'utf8');
      await fs.writeFile(join(temp, '.iris', 'ordinary', 'external.txt'), '../../target.txt\n', 'utf8');

      const result = await scanProject(temp);
      expect(result.root?.external.entries).toEqual([
        expect.objectContaining({ name: 'target.txt', kind: 'file', exists: true }),
      ]);
      expect(result.root?.children).toEqual([]);
    } finally {
      await removeTempDataDir(temp).catch(() => {});
    }
  });

  it('ignores non-md files and loose workspace-root files in the lens model', async () => {
    const { root } = await scanProject(FIXTURE);
    const allDocs: string[] = [];
    const collect = (ws: IrisWorkspace): void => {
      allDocs.push(...ws.docs.map((d) => d.path));
      ws.children.forEach(collect);
    };
    collect(root!);

    expect(allDocs.some((p) => p.endsWith('.txt'))).toBe(false);
    expect(allDocs).not.toContain('.iris/spike-auth/index.md');
  });

  it('projects body todos while preserving legacy metadata in raw frontmatter', async () => {
    const { root } = await scanProject(FIXTURE);
    const auth = root!.docs.find((d) => d.path === '.iris/issue/2026-06-10-auth-refactor.md')!;
    expect(auth.frontmatter?.labels).toEqual(['auth', 'refactor']);
    expect(auth.todos.map((t) => [t.text, t.checked])).toEqual([
      ['现状梳理', true],
      ['策略表接口设计', false],
      ['迁移现有三种格式', false],
    ]);

    const edge = root!.docs.find((d) => d.path === '.iris/issue/2026-06-12-todo-edge-cases.md')!;
    expect(edge.frontmatter?.labels).toBe('单标签');
    expect(edge.todos.map((t) => t.text)).toEqual([
      '普通未勾选项',
      '已勾选项',
      '有序列表任务',
      '嵌套任务',
    ]);
  });

  it('reports hasIris=false gracefully for a project without .iris/', async () => {
    const result = await scanProject(resolve(__dirname, '../../src'));
    expect(result.hasIris).toBe(false);
    expect(result.root).toBeNull();
  });
});

describe('scanRawTree', () => {
  it('includes filesystem modification times for folders and ordinary files', async () => {
    const tree = await scanRawTree(FIXTURE);
    const iris = tree?.children?.find((node) => node.name === '.iris');
    const misc = iris?.children?.find((node) => node.name === 'misc');
    const file = misc?.children?.find((node) => node.name === 'not-markdown.txt');
    expect(iris?.mtimeMs).toBe((await fs.stat(join(FIXTURE, '.iris'))).mtimeMs);
    expect(file?.mtimeMs).toBe((await fs.stat(join(FIXTURE, '.iris', 'misc', 'not-markdown.txt'))).mtimeMs);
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
    expect(flat).toContain('.iris/misc/not-markdown.txt');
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
    await fs.mkdir(join(temp, '.iris', 'issue', 'owner.assets', 'issue'), { recursive: true });
    await fs.writeFile(join(temp, '.iris', 'issue', 'owner.md'), '# owner\n', 'utf8');
    await fs.writeFile(join(temp, '.iris', 'issue', 'owner.assets', 'attachment.md'), '# file\n', 'utf8');
    await fs.writeFile(join(temp, '.iris', 'issue', 'owner.assets', 'issue', 'fake.md'), '# fake\n', 'utf8');

    const result = await scanProject(temp);
    expect(result.root?.docs.map((doc) => doc.path)).toEqual(['.iris/issue/owner.md']);

    const raw = await scanRawTree(temp);
    const paths: string[] = [];
    const walk = (node: NonNullable<typeof raw>): void => {
      paths.push(node.path);
      node.children?.forEach(walk);
    };
    walk(raw!);
    expect(paths).toContain('.iris/issue/owner.assets/attachment.md');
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
    const issueDir = join(temp, '.iris', 'issue');
    await fs.mkdir(issueDir, { recursive: true });
    await fs.writeFile(join(issueDir, 'kept.md'), '# kept\n', 'utf8');
    await fs.writeFile(
      join(issueDir, 'interrupted.md.123.01234567-89ab-cdef-0123-456789abcdef.tmp'),
      '# incomplete\n',
      'utf8',
    );

    const result = await scanProject(temp);

    expect(result.root?.docs.map((doc) => doc.path)).toEqual(['.iris/issue/kept.md']);
  });
});
