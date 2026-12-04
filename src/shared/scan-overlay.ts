/**
 * @file shared/scan-overlay.ts
 * @purpose Optimistic edits layered over a trusted scan snapshot.
 *
 * The renderer keeps the last committed disk snapshot (the base) separate
 * from operations that are still in flight (the overlays). The projection the
 * UI shows is `applyOverlays(base, overlays)`, recomputed whenever either
 * side changes. A newer base therefore never "paints back" an in-flight drag,
 * and an overlay never fabricates a duplicate path: it only applies while the
 * base still looks like the state the operation started from.
 *
 * Issue 2026-12-02 新建文档扫描不到的潜在问题, follow-up finding 7.
 */
import type { DocType, IrisScanResult, IrisWorkspace } from './types';
import { docPath, parentSectionPath, parseDocPath, sectionLeafName } from './layout';

export type ScanOverlay =
  | {
      kind: 'docMove';
      /** Document path before the move. */
      from: string;
      /** Document path after the move. */
      to: string;
      /** Target section ('' = the type root). */
      sectionPath: string;
    }
  | {
      kind: 'sectionOrder';
      workspacePath: string;
      type: DocType;
      parentPath: string;
      names: readonly string[];
    };

/**
 * Where an overlay stands against a base snapshot:
 * - `pending`: applying it changes the projection (the base predates it);
 * - `reflected`: the base already shows its result;
 * - `blocked`: it cannot apply without breaking the projection (its target
 *   is taken, or its source is gone) — it is then left out.
 */
export type OverlayState = 'pending' | 'reflected' | 'blocked';

const DOC_EXTENSIONS = ['.md', '.html', '.htm'] as const;

function stemOf(fileName: string): string {
  return fileName.replace(/\.(md|html?)$/i, '');
}

function docPaths(ws: IrisWorkspace): Set<string> {
  return new Set(ws.docs.map((doc) => doc.path));
}

/**
 * A document of any format with the same stem occupies a target name (they
 * would share one `<stem>.assets/` folder) — the same rule main enforces.
 * Comparison ignores case, as Windows and macOS do.
 */
export function moveTargetTaken(scan: IrisScanResult, from: string, to: string): boolean {
  const parsed = parseDocPath(to);
  if (!parsed) return false;
  const stem = stemOf(parsed.fileName).toLowerCase();
  const prefix = to.slice(0, to.length - parsed.fileName.length).toLowerCase();
  const candidates = new Set(DOC_EXTENSIONS.map((ext) => `${prefix}${stem}${ext}`));
  const ws = scan.workspaces.find((candidate) => candidate.path === parsed.workspacePath);
  if (!ws) return false;
  return ws.docs.some((doc) => doc.path !== from && candidates.has(doc.path.toLowerCase()));
}

export function overlayState(base: IrisScanResult, overlay: ScanOverlay): OverlayState {
  if (overlay.kind === 'docMove') {
    const parsed = parseDocPath(overlay.from);
    const ws = parsed && base.workspaces.find((candidate) => candidate.path === parsed.workspacePath);
    if (!ws) return 'blocked';
    const paths = docPaths(ws);
    const hasFrom = paths.has(overlay.from);
    const hasTo = paths.has(overlay.to);
    if (!hasFrom && hasTo) return 'reflected';
    if (hasFrom && !moveTargetTaken(base, overlay.from, overlay.to)) return 'pending';
    return 'blocked';
  }
  const ws = base.workspaces.find((candidate) => candidate.path === overlay.workspacePath);
  if (!ws) return 'blocked';
  const ranks = new Map(overlay.names.map((name, index) => [name, index]));
  const siblings = ws.sections.filter(
    (section) => section.type === overlay.type && parentSectionPath(section.path) === overlay.parentPath,
  );
  if (siblings.length === 0) return 'blocked';
  const differs = siblings.some(
    (section) => (ranks.get(sectionLeafName(section.path)) ?? null) !== section.rank,
  );
  return differs ? 'pending' : 'reflected';
}

function applyOne(scan: IrisScanResult, overlay: ScanOverlay): IrisScanResult {
  if (overlayState(scan, overlay) !== 'pending') return scan;
  if (overlay.kind === 'docMove') {
    const parsed = parseDocPath(overlay.from)!;
    const workspaces = scan.workspaces.map((ws) => {
      if (ws.path !== parsed.workspacePath) return ws;
      const docs = ws.docs
        .map((doc) => (doc.path === overlay.from ? { ...doc, path: overlay.to, sectionPath: overlay.sectionPath } : doc))
        .sort((a, b) => a.path.localeCompare(b.path));
      return { ...ws, docs };
    });
    return { ...scan, workspaces };
  }
  const ranks = new Map(overlay.names.map((name, index) => [name, index]));
  const workspaces = scan.workspaces.map((ws) => {
    if (ws.path !== overlay.workspacePath) return ws;
    const sections = ws.sections.map((section) =>
      section.type === overlay.type && parentSectionPath(section.path) === overlay.parentPath
        ? { ...section, rank: ranks.get(sectionLeafName(section.path)) ?? null }
        : section,
    );
    return { ...ws, sections };
  });
  return { ...scan, workspaces };
}

/** The projection: `base` with every still-applicable overlay, in order. */
export function applyOverlays(base: IrisScanResult, overlays: readonly ScanOverlay[]): IrisScanResult {
  return overlays.reduce(applyOne, base);
}

/** Target path of moving document `from` into `sectionPath` of its workspace + type. */
export function movedDocPath(from: string, sectionPath: string): string | null {
  const parsed = parseDocPath(from);
  if (!parsed) return null;
  return docPath(parsed.workspacePath, parsed.type, sectionPath, parsed.fileName);
}

/** Document paths that occur more than once (must always be empty). */
export function duplicateDocPaths(scan: IrisScanResult): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const ws of scan.workspaces) {
    for (const doc of ws.docs) {
      if (seen.has(doc.path)) duplicates.add(doc.path);
      seen.add(doc.path);
    }
  }
  return [...duplicates];
}
