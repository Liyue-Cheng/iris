/**
 * @file shared/scan-merge.ts
 * @purpose Combine an incomplete scan with the last trusted projection.
 *
 * An incomplete scan (IrisScanResult.completeness.complete === false) lists
 * every subtree it could not read as empty. Committing it verbatim would make
 * documents "disappear" for a read error, so for each failing path we keep
 * what the previous projection showed there and take everything else — which
 * was read successfully — from the new scan.
 */
import type { IrisDoc, IrisScanResult, IrisSection, IrisWorkspace } from './types';
import { IRIS_DIR } from './layout';

function covers(issuePath: string, path: string): boolean {
  return issuePath === '' || path === issuePath || path.startsWith(`${issuePath}/`);
}

function sectionDirPath(ws: IrisWorkspace, section: IrisSection): string {
  return `${ws.path}/${section.type}/${section.path}`;
}

function sectionKey(section: IrisSection): string {
  return `${section.type}\u0000${section.path}`;
}

/** True when the scan could not read everything. */
export function isIncompleteScan(scan: IrisScanResult): boolean {
  return scan.completeness?.complete === false;
}

/**
 * Merge `next` (incomplete) over `previous` (last committed). Returns `next`
 * unchanged when it is complete or there is nothing to fall back on.
 */
export function mergeIncompleteScan(
  previous: IrisScanResult | null,
  next: IrisScanResult,
): IrisScanResult {
  const completeness = next.completeness;
  if (!completeness || completeness.complete || !previous || previous.projectRoot !== next.projectRoot) {
    return next;
  }
  const issues = completeness.issues.map((issue) => issue.path);
  const affected = (path: string): boolean => issues.some((issue) => covers(issue, path));

  // The top of .iris/ itself was unreadable: nothing in `next` is trustworthy.
  if (affected(IRIS_DIR)) {
    const { snapshotSeq: _previousSeq, ...kept } = previous;
    return {
      ...kept,
      scannedAt: next.scannedAt,
      ...(next.snapshotSeq !== undefined ? { snapshotSeq: next.snapshotSeq } : {}),
      completeness,
    };
  }

  const previousByPath = new Map(previous.workspaces.map((ws) => [ws.path, ws]));
  const nextPaths = new Set(next.workspaces.map((ws) => ws.path));
  const workspaces: IrisWorkspace[] = next.workspaces.map((ws) => {
    const old = previousByPath.get(ws.path);
    if (!old) return ws;
    const docsByPath = new Map<string, IrisDoc>(ws.docs.map((doc) => [doc.path, doc]));
    for (const doc of old.docs) {
      // A document under a failing path keeps its last trusted projection —
      // both when it was not listed and when its content could not be read.
      if (affected(doc.path)) docsByPath.set(doc.path, doc);
    }
    const sections = new Map<string, IrisSection>(ws.sections.map((s) => [sectionKey(s), s]));
    for (const section of old.sections) {
      if (affected(sectionDirPath(old, section)) && !sections.has(sectionKey(section))) {
        sections.set(sectionKey(section), section);
      }
    }
    return {
      ...ws,
      docs: [...docsByPath.values()].sort((a, b) => a.path.localeCompare(b.path)),
      sections: [...sections.values()].sort(
        (a, b) => a.type.localeCompare(b.type) || a.path.localeCompare(b.path),
      ),
    };
  });
  // A whole workspace that failed keeps its previous projection.
  for (const old of previous.workspaces) {
    if (!nextPaths.has(old.path) && affected(old.path)) workspaces.push(old);
  }
  const ordered = [
    ...workspaces.filter((ws) => ws.isDefault),
    ...workspaces.filter((ws) => !ws.isDefault).sort((a, b) => a.path.localeCompare(b.path)),
  ];
  return { ...next, workspaces: ordered };
}

/** Project-relative document paths of a scan (diagnostics / reconciliation). */
export function scanDocPaths(scan: IrisScanResult): Set<string> {
  return new Set(scan.workspaces.flatMap((ws) => ws.docs.map((doc) => doc.path)));
}
