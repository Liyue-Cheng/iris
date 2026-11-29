/** Lens-layer helpers over the shared document status semantics. */
import type { IrisDoc, IrisWorkspace } from '@shared/types';
import {
  isActiveIssueStatus,
  isInactiveOpenIssueStatus,
  isResolvedIssueStatus,
} from '@shared/document-status';
import { stripDocExtension } from '@shared/html-doc';

/** Unknown/missing/deviant soft values stay visible by shared fallback policy. */
export function isActiveIssue(doc: IrisDoc): boolean {
  return isActiveIssueStatus(doc.status);
}

export function isInactiveOpenIssue(doc: IrisDoc): boolean {
  return isInactiveOpenIssueStatus(doc.status);
}

export function isResolvedIssue(doc: IrisDoc): boolean {
  return isResolvedIssueStatus(doc.status);
}

export function docDisplayTitle(doc: IrisDoc): string {
  return doc.title ?? stripDocExtension(doc.name);
}

/**
 * The lens only needs to call out meaningful status differences. Non-issue
 * documents shown in the lens are already filtered to active documents, so an
 * `Active` badge would repeat information without helping the user scan.
 */
export function shouldShowLensStatusBadge(
  doc: Pick<IrisDoc, 'type' | 'status' | 'frontmatterBroken'>,
): boolean {
  if (!doc.status || doc.frontmatterBroken) return false;
  return !(doc.type !== 'issue' && doc.status.trim().toLowerCase() === 'active');
}

/** Find a doc in any workspace by its project-relative path. */
export function findDocByPath(workspaces: readonly IrisWorkspace[], path: string): IrisDoc | null {
  for (const ws of workspaces) {
    for (const d of ws.docs) {
      if (d.path === path) return d;
    }
  }
  return null;
}

/** The workspace at exactly this path, if it is in the projection. */
export function findWorkspace(
  workspaces: readonly IrisWorkspace[],
  path: string,
): IrisWorkspace | null {
  return workspaces.find((ws) => ws.path === path) ?? null;
}

export function workspaceExists(workspaces: readonly IrisWorkspace[], path: string): boolean {
  return findWorkspace(workspaces, path) !== null;
}
