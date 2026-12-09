import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { filenameSlug } from '@shared/filename-maintenance';
import { planFilenames, previewFilenames, applyFilenames, filenameSelectionPreview } from './filename-maintenance';
import { rewriteFilenameReferences, type PathRename } from './filename-references';
import { createTempDataDir, removeTempDataDir } from './persistence';
import { ProjectManager, renameDirRobust } from './project-manager';

const dir = '.iris/default/issue/';
const old = `${dir}2026-10-01-old.md`;
const next = `${dir}2026-10-01-新标题.md`;
const moves: PathRename[] = [
  { from: old, to: next, owner: old },
  { from: old.replace('.md', '.assets'), to: next.replace('.md', '.assets'), owner: old },
];

describe('filename allocation', () => {
  it('keeps suffix holes and placeholder documents unchanged', () => {
    const path = `${dir}2026-12-09-未命名-2.md`;
    expect(planFilenames([{ path, title: '未命名' }], [path], new Set())[0]).toMatchObject({ from: path, to: path, reason: 'aligned' });
  });
  it('reserves all old names, including unchecked rows, formats and orphan companions', () => {
    const a = `${dir}2026-10-01-A.md`, b = `${dir}2026-10-01-B.htm`;
    const plan = planFilenames([{ path: a, title: 'B' }, { path: b, title: 'A' }], [a, b, `${dir}2026-10-01-B-2.assets`], new Set());
    expect(plan.map((p) => p.to)).toEqual([`${dir}2026-10-01-B-3.md`, `${dir}2026-10-01-A-2.htm`]);
    expect(plan.every((p) => p.conflict)).toBe(true);
    expect(planFilenames(plan.map((p) => ({ path: p.to, title: p.title })), plan.map((p) => p.to), new Set()).every((p) => p.reason === 'aligned')).toBe(true);
  });
  it('inherits dates, never adds today to undated legacy files, and skips session anchors', () => {
    const result = planFilenames([{ path: old, title: 'new' }, { path: `${dir}legacy.md`, title: 'new' }], [old], new Set([old]));
    expect(result[0]?.reason).toBe('live-session');
    expect(result[1]?.to).toBe(`${dir}new.md`);
  });
  it('normalizes reserved names, trailing punctuation, long Unicode and slug fallback', () => {
    expect(filenameSlug('CON.txt').slug).toBe('_CON.txt');
    expect(filenameSlug('hello. ').slug).toBe('hello');
    expect(filenameSlug('???')).toEqual({ slug: 'untitled', fallback: true });
    expect(Buffer.byteLength(filenameSlug('字'.repeat(100)).slug)).toBeLessThanOrEqual(160);
  });
});

describe('reference source surgery', () => {
  it('handles nested link labels, parentheses, definitions, encoding, query and fragment', () => {
    const source = '---\ntitle: untouched\nlabels: [keep]\n---\r\n' +
      '[a [nested] label](./2026-10-01-old.md?q=1#part "tooltip")\r\n' +
      '\n[ref]: ./2026-10-01-old.md#anchor\n[ref]\n' +
      '![image](./2026-10-01-old.assets/a%20b.png)\n';
    const result = rewriteFilenameReferences(source, `${dir}reader.md`, moves);
    expect(result.content).toContain('[a [nested] label](./2026-10-01-新标题.md?q=1#part "tooltip")');
    expect(result.content).toContain('[ref]: ./2026-10-01-新标题.md#anchor');
    expect(result.content).toContain('2026-10-01-%E6%96%B0%E6%A0%87%E9%A2%98.assets/a%20b.png');
    expect(result.content.startsWith('---\ntitle: untouched\nlabels: [keep]\n---\r\n')).toBe(true);
    expect(result.references).toHaveLength(3);
    const parentheses = [{ from: `${dir}old(a).md`, to: `${dir}new(b).md`, owner: 'p' }];
    expect(rewriteFilenameReferences('[x](old\\(a\\).md)', `${dir}reader.md`, parentheses).content).toBe('[x](new\\(b\\).md)');
  });
  it('rewrites HTML attributes and inline HTML without touching script strings/comments', () => {
    const source = '<!doctype html>\n<a class="x" href="./2026-10-01-old.md?a=1&amp;b=2">a</a>' +
      "<img src='./2026-10-01-old.assets/a.png'>" +
      '<!-- <a href="./2026-10-01-old.md"> -->' +
      '<script>const url = "./2026-10-01-old.md"</script>';
    const result = rewriteFilenameReferences(source, `${dir}reader.html`, moves);
    expect(result.references).toHaveLength(2);
    expect(result.content).toContain('href="./2026-10-01-新标题.md?a=1&amp;b=2"');
    expect(result.content).toContain("src='./2026-10-01-新标题.assets/a.png'");
    expect(result.content).toContain('const url = "./2026-10-01-old.md"');
    expect(rewriteFilenameReferences('text <a href="./2026-10-01-old.md">x</a>', `${dir}reader.md`, moves).content).toContain('新标题.md');
  });
  describe.each(['md', 'html', 'svg', 'css'])('multiline CSS references in %s', (extension) => {
    it.each([
      { name: 'LF', endings: ['\n'] },
      { name: 'CRLF', endings: ['\r\n'] },
      { name: 'mixed newlines', endings: ['\r\n', '\n', '\r\n'] },
    ])('preserves source ranges and formatting with $name', ({ endings }) => {
      const cssLines = [
        '  @import "./2026-10-01-old.assets/theme.css";',
        '  /* Keep url("./2026-10-01-old.assets/comment.png") unchanged. */',
        '  @import url(./2026-10-01-old.assets/extra.css);',
        '  .image { background: linear-gradient(red, blue), /* keep this comment',
        '    and url("./2026-10-01-old.assets/comment.png") unchanged */ url(',
        '    "./2026-10-01-old.assets/bg.png"',
        '  ); }',
        "  .link { list-style-image: url('./2026-10-01-old.md?q=1#anchor'); }",
      ];
      const lines = extension === 'css' ? cssLines : [
        ...(extension === 'md' ? ['---', 'title: 保留标题', '---', '', '# 前文 🧪', ''] :
          extension === 'svg' ? ['<svg xmlns="http://www.w3.org/2000/svg">', '<title>保留标题 🧪</title>'] :
            ['<!doctype html>', '<html><head>', '<title>保留标题 🧪</title>']),
        '<style>', ...cssLines, '</style>',
        ...(extension === 'md' ? ['', '保留后文'] : extension === 'svg' ? ['</svg>'] : ['</head><body>保留后文</body></html>']),
      ];
      const source = lines.map((line, index) => line + endings[index % endings.length]).join('');
      const before = [
        './2026-10-01-old.assets/theme.css',
        './2026-10-01-old.assets/extra.css',
        './2026-10-01-old.assets/bg.png',
        './2026-10-01-old.md?q=1#anchor',
      ];
      let expected = source;
      for (const path of before) expected = expected.replace(path, path.replace('old', '新标题'));

      const result = rewriteFilenameReferences(source, `${dir}reader.${extension}`, moves);
      expect(result.content).toBe(expected);
      expect(result.references.map((ref) => ref.before)).toEqual(before);
      for (const [index, ref] of result.references.entries()) {
        expect(ref.start).toBe(source.indexOf(before[index]!));
        expect(ref.end).toBe(ref.start + before[index]!.length);
      }
    });
  });
  it('matches project-relative tokens in prose and code but excludes absolute paths and prefixes', () => {
    const source = `${old}\n\`${old}\`，./${old}。\n${old}.backup\nE:/${old}\nhttps://host/${old}\n` +
      old.replace(/\//g, '\\');
    const result = rewriteFilenameReferences(source, `${dir}reader.md`, moves);
    expect(result.references).toHaveLength(4);
    expect(result.content).toContain(`${old}.backup`);
    expect(result.content).toContain(`E:/${old}`);
    expect(result.content).toContain(`https://host/${old}`);
    expect(result.content).toContain(next.replace(/\//g, '\\'));
  });
  it('preserves association whitespace, comments, external paths and anchors links.txt at document directory', () => {
    const source = `# ./2026-10-01-old.md\r\n\r\n  ./2026-10-01-old.md  \r\nC:/outside/a.md\r\n`;
    const result = rewriteFilenameReferences(source, `${dir}reader.assets/links.txt`, moves, dir.slice(0, -1));
    expect(result.content).toBe(source.replace('  ./2026-10-01-old.md  ', '  ./2026-10-01-新标题.md  '));
    const absolute = `C:/project/${old}\nC:/outside/${old}\n`;
    expect(rewriteFilenameReferences(absolute, '.iris/default/external.txt', moves, '.iris/default', 'C:/project').content)
      .toBe(`C:/project/${next}\nC:/outside/${old}\n`);
  });
  it('preserves frontmatter and HTML metadata, including reserved labels', () => {
    const raw = `---\ntitle: reader\nlabels: ["${old}"]\n---\n${old}`;
    const result = rewriteFilenameReferences(raw, `${dir}reader.md`, moves);
    expect(result.references).toHaveLength(1);
    expect(result.content).toContain(`labels: ["${old}"]`);
    const html = `<head><title>${old}</title><meta name="iris:labels" content="${old}"></head><p>${old}</p>`;
    const changed = rewriteFilenameReferences(html, `${dir}reader.html`, moves);
    expect(changed.references).toHaveLength(1);
    expect(changed.content).toContain(`content="${old}"`);
  });
  it('escapes CSS URL syntax in new filenames', () => {
    const renamed = [{ from: `${dir}old.png`, to: `${dir}Bob's-(new).png`, owner: old }];
    expect(rewriteFilenameReferences("a{background:url('old.png')}", `${dir}style.css`, renamed).content)
      .toBe("a{background:url('Bob%27s-%28new%29.png')}");
  });
  it('rewrites CSS and moved asset relative links while preserving URLs to external targets', () => {
    const source = '/* url(./2026-10-01-old.assets/no.png) */\na{background: url("./2026-10-01-old.assets/a.png")}';
    const result = rewriteFilenameReferences(source, `${dir}reader.assets/style.css`, [
      { from: `${dir}reader.assets/2026-10-01-old.assets`, to: `${dir}reader.assets/new.assets`, owner: old },
    ]);
    expect(result.references).toHaveLength(1);
    expect(result.content).toContain('url("./new.assets/a.png")');
    expect(result.content).toContain('/* url(./2026-10-01-old.assets/no.png) */');
    const asset = old.replace('.md', '.assets/page.html');
    const html = '<img src="../2026-10-01-old.assets/image.png"><a href="../reader.md">r</a>';
    expect(rewriteFilenameReferences(html, asset, moves).content).toContain('src="image.png"');
  });
});

describe('maintenance on disk', () => {
  let root: string;
  beforeEach(async () => {
    root = await createTempDataDir('iris-filenames-');
    await fs.mkdir(join(root, dir), { recursive: true });
  });
  afterEach(async () => { vi.restoreAllMocks(); await removeTempDataDir(root); });
  async function put(path: string, content: string): Promise<void> {
    await fs.mkdir(join(root, posixDir(path)), { recursive: true });
    await fs.writeFile(join(root, path), content);
  }
  const posixDir = (path: string): string => path.slice(0, path.lastIndexOf('/'));

  it('moves companion assets, cross-workspace links and lists; is idempotent; preserves order and external files', async () => {
    await put(old, '---\ntitle: 新标题\nstatus: Todo\n---\n![i](./2026-10-01-old.assets/i.png)\n');
    await put(old.replace('.md', '.assets/i.png'), 'binary');
    await put(old.replace('.md', '.assets/links.txt'), './2026-10-01-old.md\n../../../../outside.md\n');
    await put(old.replace('.md', '.assets/page.html'), '<a href="../2026-10-01-old.md">self</a>');
    const peer = '.iris/peer/status/reader.md';
    await put(peer, `---\ntitle: reader\n---\n[x](../../default/issue/2026-10-01-old.md)\n${old}\n`);
    await put('.iris/peer/external.txt', '../default/issue/2026-10-01-old.md\n');
    await put(`${dir}order.txt`, 'keep\n');
    await put('outside.md', old);
    const plan = await previewFilenames(root, new Set());
    expect(plan.preview.proposals.find((p) => p.from === old)?.references).toBe(6);
    const result = await applyFilenames(plan, [old], new Set(), renameDirRobust);
    expect(result.moves).toEqual([{ from: old, to: next }]);
    expect(result.rewrittenReferences).toBe(6);
    expect(await fs.readFile(join(root, next.replace('.md', '.assets/i.png')), 'utf8')).toBe('binary');
    expect(await fs.readFile(join(root, peer), 'utf8')).toContain(next);
    expect(await fs.readFile(join(root, '.iris/peer/external.txt'), 'utf8')).toContain('新标题.md');
    expect(await fs.readFile(join(root, 'outside.md'), 'utf8')).toBe(old);
    expect(await fs.readFile(join(root, `${dir}order.txt`), 'utf8')).toBe('keep\n');
    expect((await previewFilenames(root, new Set())).preview.proposals.every((p) => !!p.reason)).toBe(true);
  });
  it('yields to native event processing while recomputing references, preserving preview filenames', async () => {
    const other = `${dir}other.md`;
    await put(old, '---\ntitle: 新标题\n---\n');
    await put(other, `---\ntitle: changed\n---\n${old}\n`);
    const plan = await previewFilenames(root, new Set());
    const servicePendingEvent = vi.fn();
    setImmediate(servicePendingEvent);
    const subset = await filenameSelectionPreview(plan, [old]);
    expect(servicePendingEvent).toHaveBeenCalledOnce();
    expect(subset.files[0]?.to).toBe(other);
    expect(subset.proposals.map((p) => p.to)).toEqual(plan.preview.proposals.map((p) => p.to));
    await applyFilenames(plan, [old], new Set());
    expect(await fs.readFile(join(root, other), 'utf8')).toContain(next);
  });
  it('rejects a selection preview if the project closes while it yields', async () => {
    await put(old, '---\ntitle: 新标题\n---\n');
    const manager = new ProjectManager();
    await manager.open(root);
    try {
      const preview = await manager.previewFilenames(new Set());
      const selection = manager.previewFilenameSelection(preview.id, [old]);
      const rejected = expect(selection).rejects.toThrow('Refresh the filename preview');
      await manager.close();
      await rejected;
      expect(await fs.readFile(join(root, old), 'utf8')).toContain('title: 新标题');
    } finally { await manager.close(); }
  });
  it('does not propose resource documents or hidden staging files as PM documents', async () => {
    await put(`${dir}internal.ASSETS/page.md`, '---\ntitle: resource\n---\n');
    await put(`${dir}.staging/file.md`, '---\ntitle: staged\n---\n');
    expect((await previewFilenames(root, new Set())).preview.proposals).toEqual([]);
  });
  it('rejects stale text and occupied targets without modifying source files', async () => {
    await put(old, '---\ntitle: 新标题\n---\n');
    const plan = await previewFilenames(root, new Set());
    await put(next, 'external content');
    await expect(applyFilenames(plan, [old], new Set())).rejects.toThrow('occupied');
    expect(await fs.readFile(join(root, old), 'utf8')).toContain('title: 新标题');
    const fresh = await previewFilenames(root, new Set());
    await put(old, 'changed');
    await expect(applyFilenames(fresh, [old], new Set())).rejects.toThrow('Preview changed');
  });
  it('rolls document moves back if a companion move fails', async () => {
    await put(old, '---\ntitle: 新标题\n---\n');
    await put(old.replace('.md', '.assets/i.png'), 'image');
    const plan = await previewFilenames(root, new Set());
    await expect(applyFilenames(plan, [old], new Set(), async () => { throw new Error('injected'); })).rejects.toThrow('injected');
    expect(await fs.readFile(join(root, old), 'utf8')).toContain('新标题');
    expect(await fs.readFile(join(root, old.replace('.md', '.assets/i.png')), 'utf8')).toBe('image');
    await expect(fs.access(join(root, next))).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it.each(['status', 'issue', 'report', 'misc'] as const)('creates localized empty titles for %s and distinguishes repeated names', async (type) => {
    const manager = new ProjectManager();
    await manager.open(root);
    try {
      const payload = { workspacePath: '.iris/default', type, title: '  ', locale: 'zh-CN' as const };
      const a = await manager.createDoc(payload);
      const b = await manager.createDoc(payload);
      expect(a.path).toMatch(/未命名\.md$/);
      expect(b.path).toMatch(/未命名-2\.md$/);
      expect(await fs.readFile(join(root, a.path), 'utf8')).toContain('title: 未命名');
      const en = await manager.createDoc({ ...payload, locale: 'en-US' });
      expect(await fs.readFile(join(root, en.path), 'utf8')).toContain('title: untitled');
    } finally { await manager.close(); }
  });
  it('creates HTML placeholder metadata and keeps missing legacy titles unchanged', async () => {
    await put(`${dir}legacy.md`, 'old body\n');
    const manager = new ProjectManager();
    await manager.open(root);
    try {
      const doc = await manager.createDoc({ workspacePath: '.iris/default', type: 'report', title: '', format: 'html', locale: 'zh-CN' });
      expect(await fs.readFile(join(root, doc.path), 'utf8')).toContain('<title>未命名</title>');
      expect((await manager.previewFilenames(new Set())).proposals.find((p) => p.from.endsWith('legacy.md'))?.reason).toBe('missing-title');
    } finally { await manager.close(); }
  });
  it('retries an external creation collision without replacing the other writer', async () => {
    const manager = new ProjectManager();
    await manager.open(root);
    const original = fs.writeFile.bind(fs);
    let collision: string | null = null;
    const spy = vi.spyOn(fs, 'writeFile').mockImplementation(async (path, data, options) => {
      if (!collision && String(path).endsWith('untitled.md') && typeof options === 'object' && options?.flag === 'wx') {
        collision = String(path);
        await original(path, 'other writer');
      }
      return original(path, data, options);
    });
    try {
      const result = await manager.createDoc({ workspacePath: '.iris/default', type: 'issue', title: '' });
      expect(result.path).toMatch(/untitled-2\.md$/);
      expect(await fs.readFile(collision!, 'utf8')).toBe('other writer');
    } finally { spy.mockRestore(); await manager.close(); }
  });
});
