/**
 * Pure prompt-block parsing and replacement. Entry-file text outside Iris's
 * tagged blocks is always preserved verbatim.
 */
import { createHash } from 'node:crypto';
import type { DocType } from '@shared/types';
import { ISSUE_STATUS, REPORT_STATUS } from '@shared/document-status';
import { yamlScalar } from '@shared/markdown-utils';
import {
  LEGACY_SOFTWARE_PROMPT_HASHES,
  PROJECT_BLOCK_TAG,
  SOFTWARE_BLOCK_TAG,
  SOFTWARE_PROMPT_TEMPLATE,
  SOFTWARE_PROMPT_VERSION,
} from './iris-templates';

export function normalizePromptBody(text: string): string {
  return text.replace(/\r\n/g, '\n').trim();
}

export interface ParsedPromptBlock {
  body: string;
  hasAttributes: boolean;
  /** `name="value"` pairs from the opening tag. */
  attrs: Record<string, string>;
  /** The literal opening tag, e.g. `<iris-software version="1" sha="…">`. */
  openTag: string;
  range: [number, number];
}

function parseAttributes(openTag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of openTag.matchAll(/([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*"([^"]*)"/g)) {
    attrs[match[1]!] = match[2]!;
  }
  return attrs;
}

export class DuplicatePromptBlockError extends Error {
  constructor(public readonly tag: string) {
    super(`Multiple <${tag}> blocks are not supported`);
    this.name = 'DuplicatePromptBlockError';
  }
}

function parseTaggedBlocks(text: string, tag: string): ParsedPromptBlock[] {
  const matches = text.matchAll(
    new RegExp(`^(<${tag}\\b[^>]*>)\\r?\\n([\\s\\S]*?)^</${tag}>\\r?\\n?`, 'gm'),
  );
  return [...matches].map((match) => ({
    body: normalizePromptBody(match[2] ?? ''),
    hasAttributes: match[1] !== `<${tag}>`,
    attrs: parseAttributes(match[1]!),
    openTag: match[1]!,
    range: [match.index, (match.index ?? 0) + match[0].length],
  }));
}

function parseTaggedBlock(text: string, tag: string): ParsedPromptBlock | null {
  return parseTaggedBlocks(text, tag)[0] ?? null;
}

export function parseSoftwareBlock(text: string): ParsedPromptBlock | null {
  return parseTaggedBlock(text, SOFTWARE_BLOCK_TAG);
}

export function parseSoftwareBlocks(text: string): ParsedPromptBlock[] {
  return parseTaggedBlocks(text, SOFTWARE_BLOCK_TAG);
}

export function parseProjectBlock(text: string): ParsedPromptBlock | null {
  return parseTaggedBlock(text, PROJECT_BLOCK_TAG);
}

export function parseProjectBlocks(text: string): ParsedPromptBlock[] {
  return parseTaggedBlocks(text, PROJECT_BLOCK_TAG);
}

// ──────────────────────────────────────────────────────────────────
// Software block versioning (issue: 实现提示词的版本管理).
//
// The block is stamped `<iris-software version="N" sha="…">`. `version` is the
// integer protocol version (SOFTWARE_PROMPT_VERSION); `sha` is the 12-hex
// sha256 prefix of the normalized body, so a hand edit is detectable without
// keeping every historical template around. Classification never relies on
// "equals this build's template" alone, which is what made an older Iris
// overwrite a newer block.
// ──────────────────────────────────────────────────────────────────

/** The template a build ships; overridable in tests to simulate other builds. */
export interface SoftwarePromptBuild {
  version: number;
  body: string;
}

export function softwarePromptSha(body: string): string {
  return createHash('sha256').update(normalizePromptBody(body), 'utf8').digest('hex').slice(0, 12);
}

export const CURRENT_SOFTWARE_PROMPT_BUILD: SoftwarePromptBuild = {
  version: SOFTWARE_PROMPT_VERSION,
  body: normalizePromptBody(SOFTWARE_PROMPT_TEMPLATE),
};

function softwareOpenTag(build: SoftwarePromptBuild): string {
  return `<${SOFTWARE_BLOCK_TAG} version="${build.version}" sha="${softwarePromptSha(build.body)}">`;
}

export function buildSoftwareBlock(
  build: SoftwarePromptBuild = CURRENT_SOFTWARE_PROMPT_BUILD,
): string {
  return `${softwareOpenTag(build)}\n${normalizePromptBody(build.body)}\n</${SOFTWARE_BLOCK_TAG}>\n`;
}

export type SoftwareBlockState =
  | 'ok'
  | 'outdated'
  | 'newer'
  | 'mismatch'
  | 'modified'
  | 'missing'
  | 'malformed'
  | 'duplicate';

export interface SoftwareBlockClassification {
  state: SoftwareBlockState;
  /** Stamped protocol version; 0 = unstamped legacy; null = no single block. */
  diskVersion: number | null;
}

function stampedVersion(value: string | undefined): number | null {
  return value !== undefined && /^[1-9]\d{0,8}$/.test(value) ? Number(value) : null;
}

function inspectSoftwareBlock(
  block: ParsedPromptBlock,
  build: SoftwarePromptBuild,
): SoftwareBlockClassification {
  const version = stampedVersion(block.attrs.version);
  const bodySha = softwarePromptSha(block.body);
  if (version === null) {
    // Unstamped (or an obsolete attribute scheme): pristine only if Iris once
    // shipped exactly this body.
    const pristine =
      bodySha === softwarePromptSha(build.body) ||
      Object.prototype.hasOwnProperty.call(LEGACY_SOFTWARE_PROMPT_HASHES, bodySha);
    return { state: pristine ? 'outdated' : 'modified', diskVersion: 0 };
  }
  // A newer protocol wins over every other check: this build must not touch it.
  if (version > build.version) return { state: 'newer', diskVersion: version };
  if (block.attrs.sha !== bodySha) return { state: 'modified', diskVersion: version };
  if (version < build.version) return { state: 'outdated', diskVersion: version };
  if (block.body !== normalizePromptBody(build.body)) {
    return { state: 'mismatch', diskVersion: version };
  }
  // Same content, non-canonical tag (attribute order, extra attrs): normalize.
  if (block.openTag !== softwareOpenTag(build)) return { state: 'outdated', diskVersion: version };
  return { state: 'ok', diskVersion: version };
}

interface StrayFragment {
  start: number;
  /** Exclusive end, including the closing tag's line break. */
  end: number;
}

/**
 * Mangled managed blocks: an opener at a line start that the block parser
 * rejected (e.g. a shell wrote a literal "`n" instead of a newline) followed
 * by a closing tag before the next real block. Only that full signature
 * counts — prose that merely mentions a tag (mid-line, or a lone closer) is
 * user content and is left alone.
 */
function findStraySoftwareFragments(text: string, blocks: ParsedPromptBlock[]): StrayFragment[] {
  const inBlock = (index: number): boolean =>
    blocks.some((block) => index >= block.range[0] && index < block.range[1]);
  const close = `</${SOFTWARE_BLOCK_TAG}>`;
  const strays: StrayFragment[] = [];
  let consumedUntil = 0;
  for (const match of text.matchAll(new RegExp(`^<${SOFTWARE_BLOCK_TAG}\\b`, 'gm'))) {
    const start = match.index ?? 0;
    if (start < consumedUntil || inBlock(start)) continue;
    const nextBlock = blocks.find((block) => block.range[0] > start)?.range[0] ?? text.length;
    const closeAt = text.indexOf(close, start);
    if (closeAt === -1 || closeAt >= nextBlock) continue;
    let end = closeAt + close.length;
    if (text[end] === '\r') end += 1;
    if (text[end] === '\n') end += 1;
    strays.push({ start, end });
    consumedUntil = end;
  }
  return strays;
}

/** Remove mangled fragments, collapsing the blank line they leave behind. */
function stripStraySoftwareFragments(text: string): string {
  const strays = findStraySoftwareFragments(text, parseSoftwareBlocks(text)).reverse();
  let next = text;
  for (const { start, end } of strays) {
    const before = next.slice(0, start);
    let after = next.slice(end);
    if (before === '') after = after.replace(/^(?:\r?\n)+/, '');
    else if (before.endsWith('\n\n') && /^\r?\n/.test(after)) after = after.replace(/^\r?\n/, '');
    next = before + after;
  }
  return next;
}

export function classifySoftwareBlock(
  text: string,
  build: SoftwarePromptBuild = CURRENT_SOFTWARE_PROMPT_BUILD,
): SoftwareBlockClassification {
  const blocks = parseSoftwareBlocks(text);
  if (blocks.length > 1) return { state: 'duplicate', diskVersion: null };
  const block = blocks[0] ?? null;
  const hasStrays = findStraySoftwareFragments(text, blocks).length > 0;
  if (!block) return { state: hasStrays ? 'malformed' : 'missing', diskVersion: null };
  const inspected = inspectSoftwareBlock(block, build);
  if (inspected.state === 'newer') return inspected;
  if (hasStrays) return { state: 'malformed', diskVersion: inspected.diskVersion };
  return inspected;
}

export type UpsertAction = 'created' | 'updated' | 'removed' | 'unchanged';

function upsertTaggedBlock(
  text: string,
  tag: string,
  body: string | null,
  openTag = `<${tag}>`,
): { text: string; action: UpsertAction } {
  const blocks = parseTaggedBlocks(text, tag);
  if (blocks.length > 1) throw new DuplicatePromptBlockError(tag);
  const existing = blocks[0] ?? null;
  const normalized = body === null ? '' : normalizePromptBody(body);

  if (normalized === '') {
    if (!existing) return { text, action: 'unchanged' };
    let [start, end] = existing.range;
    if (start > 0 && text.slice(0, start).endsWith('\n\n')) start -= 1;
    return { text: text.slice(0, start) + text.slice(end), action: 'removed' };
  }

  const block = `${openTag}\n${normalized}\n</${tag}>\n`;
  if (!existing) {
    if (text.trim() === '') return { text: block, action: 'created' };
    const separator = text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    return { text: `${text}${separator}${block}`, action: 'created' };
  }
  if (existing.body === normalized && existing.openTag === openTag) {
    return { text, action: 'unchanged' };
  }
  const [start, end] = existing.range;
  return { text: text.slice(0, start) + block + text.slice(end), action: 'updated' };
}

export type SoftwareUpsertAction = 'created' | 'updated' | 'unchanged' | 'skipped-newer';

export interface SoftwareUpsertOptions {
  /** Explicit, user-confirmed overwrite of a block written by a newer Iris. */
  allowDowngrade?: boolean;
  build?: SoftwarePromptBuild;
}

/**
 * Insert or refresh the software block. This is the single write path for the
 * software layer, so the no-downgrade guard lives here: a block stamped with a
 * newer protocol is returned untouched (`skipped-newer`) unless the caller
 * passes `allowDowngrade`. Bounded stray fragments are cleaned up on write.
 */
export function upsertSoftwareBlock(
  text: string,
  options: SoftwareUpsertOptions = {},
): { text: string; action: SoftwareUpsertAction; previousVersion: number | null } {
  const build = options.build ?? CURRENT_SOFTWARE_PROMPT_BUILD;
  const blocks = parseSoftwareBlocks(text);
  if (blocks.length > 1) throw new DuplicatePromptBlockError(SOFTWARE_BLOCK_TAG);
  const existing = blocks[0] ?? null;
  const previous = existing ? inspectSoftwareBlock(existing, build) : null;
  const previousVersion = previous?.diskVersion ?? null;
  if (previous?.state === 'newer' && !options.allowDowngrade) {
    return { text, action: 'skipped-newer', previousVersion };
  }
  const cleaned = stripStraySoftwareFragments(text);
  const result = upsertTaggedBlock(cleaned, SOFTWARE_BLOCK_TAG, build.body, softwareOpenTag(build));
  const action: SoftwareUpsertAction =
    result.action === 'removed'
      ? 'updated'
      : result.action === 'unchanged' && cleaned !== text
        ? 'updated'
        : result.action;
  return { text: result.text, action, previousVersion };
}

export function removeSoftwareBlock(text: string): { text: string; action: UpsertAction } {
  return upsertTaggedBlock(text, SOFTWARE_BLOCK_TAG, null);
}

export function upsertProjectBlock(
  text: string,
  body: string | null,
): { text: string; action: UpsertAction } {
  return upsertTaggedBlock(text, PROJECT_BLOCK_TAG, body);
}

export function docSkeleton(type: DocType, title: string): string {
  const lines = [`title: ${yamlScalar(title)}`];
  if (type === 'issue') lines.push(`status: ${ISSUE_STATUS.todo}`);
  if (type !== 'issue') lines.push(`status: ${REPORT_STATUS.active}`);
  return `---\n${lines.join('\n')}\n---\n`;
}
