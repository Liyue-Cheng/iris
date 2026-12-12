/** Parse destinations, then splice source ranges: never serialize a document. */
import { posix } from 'node:path';
import { isPathListFile } from './path-list';
import { parse as parseMarkdown, preprocess, postprocess } from 'micromark';
import { decodeString } from 'micromark-util-decode-string';
import { parse as parseHtml, type DefaultTreeAdapterMap } from 'parse5';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';
import { splitFrontmatter } from '@shared/markdown-utils';
import type { FilenameReference } from '@shared/filename-maintenance';

export interface PathRename { from: string; to: string; owner: string }

export function mappedPath(path: string, moves: readonly PathRename[]): { path: string; owner?: string } {
  const compare = process.platform === 'win32' ? path.toLowerCase() : path;
  for (const move of moves) {
    const from = process.platform === 'win32' ? move.from.toLowerCase() : move.from;
    if (compare === from || compare.startsWith(`${from}/`)) {
      return { path: move.to + path.slice(move.from.length), owner: move.owner };
    }
  }
  return { path };
}

type Mode = 'markdown' | 'html' | 'css' | 'list' | 'bare';

export function rewriteFilenameReferences(
  raw: string, file: string, moves: readonly PathRename[],
  { structuredOnly = false }: { structuredOnly?: boolean } = {},
): { content: string; references: FilenameReference[] } {
  const references: FilenameReference[] = [];
  const destinations: Array<{ start: number; end: number }> = [];
  const list = isPathListFile(file);
  const oldBase = posix.dirname(file);
  const movedSource = mappedPath(file, moves);
  const newBase = { path: posix.dirname(movedSource.path), owner: movedSource.owner };

  function destination(start: number, end: number, value: string, mode: Mode): void {
    if (mode !== 'bare') destinations.push({ start, end });
    else if (destinations.some((span) => start < span.end && end > span.start)) return;
    if (references.some((r) => start < r.end && end > r.start)) return;
    const before = raw.slice(start, end);
    const slashValue = value.replace(/\\/g, '/');
    if (/^(?:[a-z][a-z\d+.-]*:|\/|#|\?)/i.test(slashValue)) return;
    const suffixAt = mode === 'list' || mode === 'bare' ? -1 : slashValue.search(/[?#]/);
    const suffix = suffixAt < 0 ? '' : slashValue.slice(suffixAt);
    const urlPath = suffixAt < 0 ? slashValue : slashValue.slice(0, suffixAt);
    let decoded: string;
    try { decoded = mode === 'list' || mode === 'bare' ? urlPath : decodeURIComponent(urlPath); }
    catch { return; }
    const projectRelative = mode === 'list' || mode === 'bare';
    const target = posix.normalize(projectRelative ? decoded.replace(/^\.\//, '') : posix.join(oldBase, decoded));
    const mapped = mappedPath(target, moves);
    // Rebase relative references within a moved resource directory as well.
    const owners = [...new Set([mapped.owner, !projectRelative ? newBase.owner : undefined].filter((x): x is string => !!x))];
    if (owners.length === 0) return;
    // Paths are project-relative. Avoid posix.relative resolving ../ against the app's cwd.
    const unchanged = !projectRelative && posix.normalize(posix.join(newBase.path, decoded)) === mapped.path;
    if (unchanged && oldBase === newBase.path) return;
    let next = projectRelative ? mapped.path : posix.relative('/' + newBase.path, '/' + mapped.path);
    if (!projectRelative && (mapped.path === '..' || mapped.path.startsWith('../'))) {
      next = '../'.repeat(newBase.path.split('/').length) + mapped.path;
    }
    if (next === '') next = '.';
    if (decoded.startsWith('./') && !next.startsWith('.')) next = `./${next}`;
    if (decoded.endsWith('/') && !next.endsWith('/')) next += '/';
    if (mode === 'list' && next.startsWith('#')) next = './' + next;
    // A round trip may expose a shorter relative path. Keep the original
    // spelling for unchanged distances (including URL escapes).
    if (unchanged && next.split('/').length >= decoded.split('/').length) return;
    if (mode !== 'list' && mode !== 'bare') {
      // Keep already encoded links encoded, and escape URL delimiters in new names.
      next = /%[\da-f]{2}/i.test(urlPath)
        ? next.split('/').map((part) => encodeURIComponent(part)).join('/')
        : next.replace(/[%?#\s"<>']/g, (char) => char === "'" ? '%27' : encodeURIComponent(char));
    }
    next += suffix;
    if (mode === 'markdown') next = next.replace(/[()]/g, '\\$&');
    if (mode === 'css') next = next.replace(/[()]/g, (char) => char === '(' ? '%28' : '%29');
    if (mode === 'html') next = next.replace(/&/g, '&amp;').replace(/'/g, '&#39;');
    if ((mode === 'bare' || mode === 'list') && value.includes('\\')) next = next.replace(/\//g, '\\');
    if (next !== before) references.push({ start, end, before, after: next, owners });
  }

  function css(text: string, offset: number): void {
    const tree = postcss.parse(text);
    function values(value: string, at: number, importRule = false): void {
      valueParser(value).walk((node) => {
        if (node.type === 'function' && node.value.toLowerCase() === 'url') {
          for (const child of node.nodes) {
            if (child.type === 'word' || child.type === 'string') {
              const quote = child.type === 'string' ? 1 : 0;
              destination(at + child.sourceIndex + quote, at + child.sourceEndIndex - quote, child.value, 'css');
            }
          }
          return false;
        }
        if (importRule && node.type === 'string') {
          destination(at + node.sourceIndex + 1, at + node.sourceEndIndex - 1, node.value, 'css');
        }
        return undefined;
      });
    }
    tree.walkDecls((decl) => {
      const at = (decl.source?.start?.offset ?? 0) + decl.prop.length + (decl.raws.between ?? ':').length;
      // PostCSS may omit comments from parsed values; keep their source width.
      values(decl.raws.value?.raw ?? decl.value, offset + at);
    });
    tree.walkAtRules('import', (rule) => {
      const at = (rule.source?.start?.offset ?? 0) + 1 + rule.name.length + (rule.raws.afterName ?? ' ').length;
      values(rule.raws.params?.raw ?? rule.params, offset + at, true);
    });
  }

  function html(text: string, offset: number): void {
    const tree = parseHtml(text, { sourceCodeLocationInfo: true });
    function visit(node: DefaultTreeAdapterMap['node']): void {
      if ('attrs' in node) {
        if ((node.tagName === 'meta' || node.tagName === 'title') && node.sourceCodeLocation) {
          destinations.push({ start: offset + node.sourceCodeLocation.startOffset, end: offset + node.sourceCodeLocation.endOffset });
        }
        for (const attr of node.attrs) {
          const name = attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name;
          const loc = node.sourceCodeLocation?.attrs?.[name];
          if (!loc) continue;
          const source = text.slice(loc.startOffset, loc.endOffset);
          const equals = source.indexOf('=');
          if (equals < 0) continue;
          let start = equals + 1;
          while (/\s/.test(source[start] ?? '') && start < source.length) start++;
          const quoted = source[start] === '"' || source[start] === "'";
          const from = offset + loc.startOffset + start + (quoted ? 1 : 0);
          const to = offset + loc.endOffset - (quoted ? 1 : 0);
          if (['href', 'src', 'xlink:href', 'poster', 'data'].includes(name)) {
            destination(from, to, attr.value, 'html');
          } else if (name === 'style') {
            // Parse the actual source so entity spelling never shifts offsets.
            css(raw.slice(from, to), from);
          } else if (name === 'srcset') {
            // HTML srcset candidates have URL + optional descriptor. Data URLs
            // are ignored; ordinary relative candidates cannot contain commas.
            const sourceValue = raw.slice(from, to);
            for (const match of sourceValue.matchAll(/(?:^|,\s*)([^\s,]+)(?:\s+[^,]*)?/g)) {
              const url = match[1]!;
              const at = from + match.index! + match[0].indexOf(url);
              destination(at, at + url.length, url, 'html');
            }
          }
        }
        if (node.tagName === 'style') {
          for (const child of node.childNodes) {
            if (child.nodeName === '#text' && 'value' in child && child.sourceCodeLocation) {
              // parse5 normalizes CRLF in text values; source offsets still use raw text.
              const start = offset + child.sourceCodeLocation.startOffset;
              const end = offset + child.sourceCodeLocation.endOffset;
              css(raw.slice(start, end), start);
            }
          }
        }
        if ('content' in node) visit(node.content as DefaultTreeAdapterMap['node']);
      }
      if ('childNodes' in node) node.childNodes.forEach(visit);
    }
    visit(tree);
  }

  if (list) {
    let at = 0;
    for (const line of raw.split(/(?<=\n)/)) {
      const value = line.trim();
      if (value && !value.startsWith('#')) {
        const start = at + line.indexOf(value);
        destination(start, start + value.length, value, 'list');
      }
      at += line.length;
    }
  } else if (/\.md$/i.test(file)) {
    const { fmBlock, body } = splitFrontmatter(raw);
    if (fmBlock) destinations.push({ start: 0, end: fmBlock.length });
    const events = postprocess(parseMarkdown().document().write(preprocess()(body, 'utf8', true)));
    for (const [kind, token] of events) {
      if (kind !== 'exit') continue;
      const from = fmBlock.length + token.start.offset;
      const to = fmBlock.length + token.end.offset;
      if (['codeText', 'codeFenced', 'codeIndented'].includes(token.type)) destinations.push({ start: from, end: to });
      if (['resourceDestinationString', 'definitionDestinationString'].includes(token.type)) {
        destination(from, to, decodeString(raw.slice(from, to)), 'markdown');
      }
      if (token.type === 'htmlFlow' || token.type === 'htmlText') html(raw.slice(from, to), from);
    }
  } else if (/\.(html?|svg)$/i.test(file)) {
    html(raw, 0);
  } else if (/\.css$/i.test(file)) {
    css(raw, 0);
  }

  if (!list && !structuredOnly && /\.(md|html?|css|svg)$/i.test(file)) {
    // Dragged document paths have no persisted source tag. Match only known
    // project-relative .iris paths outside code examples, as shown in preview.
    const boundary = (char: string | undefined): boolean => !char || /[\s`'"<>()[\]{},;:!?，。；：！？、]/u.test(char);
    for (const move of moves) {
      const forms = [move.from, move.from.replace(/\//g, '\\')];
      for (const form of forms) {
        let at = raw.indexOf(form);
        while (at >= 0) {
          const preceding = raw.slice(Math.max(0, at - 2), at);
          const start = preceding === './' || preceding === '.\\' ? at - 2 : at;
          const end = at + form.length;
          if (boundary(raw[start - 1]) && (boundary(raw[end]) || raw[end] === '#' || raw[end] === '?' ||
              (move.from.endsWith('.assets') && (raw[end] === '/' || raw[end] === '\\')) ||
              (raw[end] === '.' && boundary(raw[end + 1])))) {
            const before = raw.slice(start, end);
            destination(start, end, before, 'bare');
          }
          at = raw.indexOf(form, end);
        }
      }
    }
  }
  references.sort((a, b) => a.start - b.start);
  return { content: applyReferenceEdits(raw, references), references };
}

export function applyReferenceEdits(raw: string, references: readonly FilenameReference[]): string {
  for (const edit of [...references].sort((a, b) => b.start - a.start)) {
    raw = raw.slice(0, edit.start) + edit.after + raw.slice(edit.end);
  }
  return raw;
}
