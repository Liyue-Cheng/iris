/**
 * @file src/shared/layout.ts
 * @purpose The ONLY module that knows the shape of `.iris/` (layout v2).
 *
 *   .iris/<workspace>/<type>/<section...>/<doc>
 *
 * - workspace: a direct child of `.iris/`. `default` is the reserved default
 *   workspace; every other workspace is a peer of it. Workspaces never nest.
 * - type: status | issue | report | misc, only as a direct child of a
 *   workspace root.
 * - section: any directories below a type folder. Sections never change the
 *   type or the workspace, whatever they are called (`issue/report/` is just
 *   the section `report`).
 * - doc: a `.md` / `.html` file.
 *
 * `.iris/` itself holds only workspace folders plus the project files
 * (`settings.json`, `settings-protocol.md`, `document-operations-protocol.md`, `styles.json`). The legacy layout (typed folders directly
 * under `.iris/`) is rejected, never adapted.
 *
 * Every path is project-relative with forward slashes. Other modules build,
 * split and compare `.iris` paths through these helpers instead of string
 * literals (enforced by scripts/check-layout-literals.mjs).
 */
import { DOC_TYPES, type DocType } from './types';

export const IRIS_DIR = '.iris';
export const LAYOUT_VERSION = 2;
export const DEFAULT_WORKSPACE_NAME = 'default';
export const DEFAULT_WORKSPACE_PATH = `${IRIS_DIR}/${DEFAULT_WORKSPACE_NAME}`;
export const PROJECT_SETTINGS_PATH = `${IRIS_DIR}/settings.json`;
export const SETTINGS_PROTOCOL_PATH = `${IRIS_DIR}/settings-protocol.md`;
export const DOCUMENT_OPERATIONS_PROTOCOL_PATH = `${IRIS_DIR}/document-operations-protocol.md`;
export const PROJECT_STYLES_PATH = `${IRIS_DIR}/styles.json`;
/** Project-level files that live directly in `.iris/`. */
export const PROJECT_FILE_NAMES: readonly string[] = ['settings.json', 'settings-protocol.md', 'document-operations-protocol.md', 'styles.json'];

export function isDocType(name: string): name is DocType {
  return (DOC_TYPES as readonly string[]).includes(name);
}

export function isDefaultWorkspacePath(path: string | null | undefined): boolean {
  return path === DEFAULT_WORKSPACE_PATH;
}

/** `.iris/<name>` for a workspace folder name. */
export function workspaceRootPath(name: string): string {
  return `${IRIS_DIR}/${name}`;
}

/** Folder name of a workspace path (`.iris/default` → `default`). */
export function workspaceNameOf(workspacePath: string): string {
  return workspacePath.slice(IRIS_DIR.length + 1);
}

/** True for `.iris/<one segment>` (the only legal workspace path shape). */
export function isWorkspacePath(path: string): boolean {
  if (!path.startsWith(`${IRIS_DIR}/`)) return false;
  const name = workspaceNameOf(path);
  return name.length > 0 && !name.includes('/') && validateWorkspaceName(name) === null;
}

/** True when the path lies inside `.iris/` (or is `.iris` itself). */
export function isInsideIris(path: string): boolean {
  const portable = path.replace(/\\/g, '/');
  return portable === IRIS_DIR || portable.startsWith(`${IRIS_DIR}/`);
}

export type WorkspaceNameError = 'invalid' | 'reserved';

/** Characters no path segment may contain on any supported platform. */
const INVALID_SEGMENT = /[\\/:*?"<>|\u0000-\u001f]/;

/**
 * Validate a new peer workspace folder name. `default`, the type names and
 * the project file names are reserved case-insensitively, so a workspace can
 * never collide with them on a case-insensitive file system.
 */
export function validateWorkspaceName(name: string): WorkspaceNameError | null {
  if (name !== name.trim() || name === '' || INVALID_SEGMENT.test(name)) return 'invalid';
  if (name.startsWith('.') || name.endsWith('.') || name.toLowerCase().endsWith('.assets')) {
    return 'invalid';
  }
  const lower = name.toLowerCase();
  if (
    lower === DEFAULT_WORKSPACE_NAME ||
    isDocType(lower) ||
    PROJECT_FILE_NAMES.includes(lower)
  ) {
    return 'reserved';
  }
  return null;
}

/** A workspace path may name the default workspace; new peers may not. */
export function isValidWorkspacePath(path: string): boolean {
  return path === DEFAULT_WORKSPACE_PATH || isWorkspacePath(path);
}

/** `.iris/<ws>/<type>` */
export function typeDirPath(workspacePath: string, type: DocType): string {
  return `${workspacePath}/${type}`;
}

/** `.iris/<ws>/<type>[/<section>]` */
export function sectionDirPath(workspacePath: string, type: DocType, sectionPath: string): string {
  return sectionPath === '' ? typeDirPath(workspacePath, type) : `${typeDirPath(workspacePath, type)}/${sectionPath}`;
}

/** `.iris/<ws>/<type>[/<section>]/<file>` */
export function docPath(
  workspacePath: string,
  type: DocType,
  sectionPath: string,
  fileName: string,
): string {
  return `${sectionDirPath(workspacePath, type, sectionPath)}/${fileName}`;
}

export interface ParsedDocPath {
  workspacePath: string;
  workspaceName: string;
  type: DocType;
  /** Relative to the type folder; '' for a doc directly in the type folder. */
  sectionPath: string;
  fileName: string;
}

/** Split a layout-v2 document path; null when it does not follow the grammar. */
export function parseDocPath(path: string): ParsedDocPath | null {
  const segments = path.replace(/\\/g, '/').split('/');
  if (segments.length < 4 || segments[0] !== IRIS_DIR) return null;
  const [, workspaceName, type, ...rest] = segments;
  if (!workspaceName || !type || !isDocType(type)) return null;
  const workspacePath = workspaceRootPath(workspaceName);
  if (!isValidWorkspacePath(workspacePath)) return null;
  const fileName = rest.pop();
  if (!fileName || rest.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return null;
  }
  return { workspacePath, workspaceName, type, sectionPath: rest.join('/'), fileName };
}

export function workspaceOf(path: string): string | null {
  return parseDocPath(path)?.workspacePath ?? null;
}

export function typeOf(path: string): DocType | null {
  return parseDocPath(path)?.type ?? null;
}

export function sectionPathOf(path: string): string | null {
  return parseDocPath(path)?.sectionPath ?? null;
}

export type SectionPathError = 'invalid';

/**
 * Normalize a user-entered section path (`auth`, `auth/login`, ` a\b `).
 * Returns the canonical '/'-joined form ('' = type root) or null when any
 * segment is unusable (empty after trim, `.`/`..`, hidden, `.assets`,
 * platform-reserved characters).
 */
export function normalizeSectionPath(input: string): string | null {
  const trimmed = input.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (trimmed === '') return '';
  const segments = trimmed.split('/').map((segment) => segment.trim());
  for (const segment of segments) {
    if (!isValidSectionSegment(segment)) return null;
  }
  return segments.join('/');
}

export function isValidSectionSegment(segment: string): boolean {
  return (
    segment !== '' &&
    !INVALID_SEGMENT.test(segment) &&
    !segment.startsWith('.') &&
    !segment.endsWith('.') &&
    !segment.toLowerCase().endsWith('.assets')
  );
}

/** Parent section of `a/b/c` is `a/b`; of a top-level section, ''. */
export function parentSectionPath(sectionPath: string): string {
  const index = sectionPath.lastIndexOf('/');
  return index === -1 ? '' : sectionPath.slice(0, index);
}

/** Leaf segment of a section path. */
export function sectionLeafName(sectionPath: string): string {
  return sectionPath.slice(sectionPath.lastIndexOf('/') + 1);
}

/** Every ancestor of a section, outermost first, including itself (`a`, `a/b`). */
export function sectionAncestors(sectionPath: string): string[] {
  if (sectionPath === '') return [];
  const segments = sectionPath.split('/');
  return segments.map((_, index) => segments.slice(0, index + 1).join('/'));
}

// ── layout detection ────────────────────────────────────────────────

export const INVALID_LAYOUT_MESSAGE =
  `Unsupported ${IRIS_DIR} layout. Expected ${IRIS_DIR}/<workspace>/<type>/, ` +
  `with the default workspace named exactly "${DEFAULT_WORKSPACE_NAME}".`;

export type LayoutState = 'none' | 'uninitialized' | 'v2' | 'invalid';

export interface IrisRootListing {
  /** Directory names directly inside `.iris/` (null when `.iris/` is absent). */
  dirs: readonly string[] | null;
}

/**
 * Classify `.iris/` by its top level only.
 * - none: no `.iris/`.
 * - invalid: typed folders directly under `.iris/`, or a case-variant of
 *   `default` (for example `Default/`).
 * - uninitialized: `.iris/` exists but has no default workspace yet.
 * - v2: `.iris/default/` exists.
 */
export function classifyLayout(listing: IrisRootListing): LayoutState {
  if (listing.dirs === null) return 'none';
  const hasDefault = listing.dirs.includes(DEFAULT_WORKSPACE_NAME);
  const defaultVariant = listing.dirs.some(
    (name) => name !== DEFAULT_WORKSPACE_NAME && name.toLowerCase() === DEFAULT_WORKSPACE_NAME,
  );
  const misplacedTypes = listing.dirs.some((name) => isDocType(name.toLowerCase()));
  if (defaultVariant || misplacedTypes) return 'invalid';
  return hasDefault ? 'v2' : 'uninitialized';
}

// ── relative links ──────────────────────────────────────────────────

const posix = {
  dirname(path: string): string {
    const index = path.lastIndexOf('/');
    return index === -1 ? '' : path.slice(0, index);
  },
  normalize(path: string): string {
    const out: string[] = [];
    for (const segment of path.split('/')) {
      if (segment === '' || segment === '.') continue;
      if (segment === '..') {
        if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
        else out.push('..');
      } else out.push(segment);
    }
    return out.join('/');
  },
  relative(fromDir: string, to: string): string {
    const from = fromDir === '' ? [] : fromDir.split('/');
    const target = to === '' ? [] : to.split('/');
    let common = 0;
    while (common < from.length && common < target.length && from[common] === target[common]) common++;
    return [...from.slice(common).map(() => '..'), ...target.slice(common)].join('/');
  },
};

/**
 * The single companion directory of a document: `.iris/.../name.md` →
 * `.iris/.../name.assets` (project-relative, forward slashes). Only the last
 * extension is dropped (`name.h2.html` → `name.h2.assets`), matching import.
 */
export function companionAssetPath(docPath: string): string {
  const dir = posix.dirname(docPath);
  const base = dir === '' ? docPath : docPath.slice(dir.length + 1);
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return dir === '' ? `${stem}.assets` : `${dir}/${stem}.assets`;
}

function isExternalTarget(target: string): boolean {
  return (
    target === '' ||
    target.startsWith('#') ||
    target.startsWith('/') ||
    target.startsWith('\\') ||
    /^[a-z][a-z\d+.-]*:/i.test(target) ||
    /^[a-z]:[\\/]/i.test(target)
  );
}

/**
 * Recompute one relative link target after its document moved from
 * `oldDocPath` to `newDocPath`. `mapTarget` relocates targets that moved in
 * the same operation (for example the document's own `.assets/` folder).
 * Anchors and queries are preserved; absolute paths, URLs and fragments are
 * returned unchanged, as is any target that still resolves to the same place.
 */
export function rebaseRelativeTarget(
  target: string,
  oldDocPath: string,
  newDocPath: string,
  mapTarget: (projectPath: string) => string = (path) => path,
): string {
  if (isExternalTarget(target)) return target;
  const match = /^([^#?]*)(.*)$/s.exec(target);
  const pathPart = match?.[1] ?? '';
  const suffix = match?.[2] ?? '';
  if (pathPart === '') return target;
  const oldDir = posix.dirname(oldDocPath);
  const newDir = posix.dirname(newDocPath);
  const resolved = mapTarget(posix.normalize(`${oldDir}/${pathPart}`));
  if (posix.normalize(`${newDir}/${pathPart}`) === resolved) return target;
  let next = posix.relative(newDir, resolved);
  if (next === '') next = '.';
  if (pathPart.endsWith('/') && !next.endsWith('/')) next += '/';
  if (pathPart.startsWith('./') && !next.startsWith('.')) next = `./${next}`;
  return next + suffix;
}

/**
 * Rebase every relative link/image target of a Markdown document: inline
 * `[x](target)`, reference definitions `[x]: target`, and HTML `src`/`href`
 * attributes. Fenced code blocks and inline code spans are left untouched.
 */
export function rebaseMarkdownLinks(
  text: string,
  oldDocPath: string,
  newDocPath: string,
  mapTarget?: (projectPath: string) => string,
): string {
  const rebase = (target: string): string =>
    rebaseRelativeTarget(target, oldDocPath, newDocPath, mapTarget);
  let fence: string | null = null;
  return text
    .split(/(?<=\n)/)
    .map((line) => {
      const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (marker) {
        const char = marker[1]![0]!;
        if (fence === null) fence = char;
        else if (fence === char) fence = null;
        return line;
      }
      if (fence !== null) return line;
      return line
        .split(/(`+[^`]*`+)/)
        .map((segment) => {
          if (segment.startsWith('`')) return segment;
          return segment
            .replace(
              /(\]\(<?)([^)\s>]+)(>?(?:\s+"[^"]*")?\))/g,
              (_, pre: string, target: string, post: string) => pre + rebase(target) + post,
            )
            .replace(
              /^(\s{0,3}\[[^\]]+\]:\s*<?)(\S+?)(>?(?:\s|$))/,
              (_, pre: string, target: string, post: string) => pre + rebase(target) + post,
            )
            .replace(
              /(\b(?:src|href)=")([^"]+)(")/g,
              (_, pre: string, target: string, post: string) => pre + rebase(target) + post,
            );
        })
        .join('');
    })
    .join('');
}
