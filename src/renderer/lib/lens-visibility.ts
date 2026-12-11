/**
 * Which session anchors have a row in the left pane's document tree.
 *
 * Structural, never geometric: a row counts as shown when the tree renders it,
 * whether or not it is scrolled into view. Fold state, the text filter and the
 * pane mode only change on a deliberate user action, so anything derived from
 * this stays put while the user scrolls or while other areas resize.
 *
 * The filter helpers here are the ones LensTree itself renders with — keep the
 * two in step by sharing them, not by copying the rules.
 */
import type { IrisDoc, IrisWorkspace } from '@shared/types';
import { sectionAncestors } from '@shared/layout';
import { isActiveDocumentStatus } from '@shared/document-status';
import { docDisplayTitle } from './doc-utils';
import { sectionMatchesFilter } from './section-tree';
import {
  leftPaneSectionKey,
  leftPaneTypeKey,
  type LeftPaneMode,
  type LeftPaneProjectPrefs,
} from './left-pane-prefs';
import type { SessionAnchor } from './session-projection';

/** Text filter over file name + display title (case-insensitive). */
export function matchesFilter(doc: IrisDoc, filter: string): boolean {
  if (filter === '') return true;
  return (
    doc.name.toLowerCase().includes(filter) ||
    docDisplayTitle(doc).toLowerCase().includes(filter)
  );
}

/** A document or its section name matches the text filter. */
export function matchesLensFilter(doc: IrisDoc, filter: string): boolean {
  return matchesFilter(doc, filter) || sectionMatchesFilter(doc.sectionPath, filter);
}

/** Whether a workspace holds anything the current text filter keeps. */
export function workspaceHasFilterHit(ws: IrisWorkspace, filter: string): boolean {
  return (
    ws.docs.some((doc) => matchesLensFilter(doc, filter)) ||
    ws.sections.some((section) => sectionMatchesFilter(section.path, filter))
  );
}

/** A workspace's own content (hub sessions, type sections) is unfolded. */
export function workspaceContentOpen(
  ws: IrisWorkspace,
  prefs: LeftPaneProjectPrefs,
  filter: string,
): boolean {
  return (
    (filter !== '' && workspaceHasFilterHit(ws, filter)) ||
    (prefs.workspaces[ws.path] ?? ws.isDefault)
  );
}

export interface LensVisibilityContext {
  /** The document tree is what the left pane shows (not files / Git / empty). */
  treeShown: boolean;
  mode: LeftPaneMode;
  filter: string;
  prefs: LeftPaneProjectPrefs;
  workspaces: readonly IrisWorkspace[];
}

/**
 * True when the tree renders a row that carries this session's status: the
 * document row for a document anchor, the hub session row for a workspace one.
 * Callers only ask about anchors that hold a session, so an issue is never
 * dropped by the lens's "active issues" rule.
 */
export function anchorShownInTree(anchor: SessionAnchor, ctx: LensVisibilityContext): boolean {
  if (!ctx.treeShown || ctx.mode !== 'documents') return false;
  if (anchor.kind === 'workspace') {
    const ws = ctx.workspaces.find((candidate) => candidate.path === anchor.path);
    return ws !== undefined && workspaceContentOpen(ws, ctx.prefs, ctx.filter);
  }
  for (const ws of ctx.workspaces) {
    const doc = ws.docs.find((candidate) => candidate.path === anchor.path);
    if (!doc) continue;
    if (!workspaceContentOpen(ws, ctx.prefs, ctx.filter)) return false;
    if (doc.type !== 'issue' && !isActiveDocumentStatus(doc.status)) return false;
    // A text filter forces every kept type and section open.
    if (ctx.filter !== '') return matchesLensFilter(doc, ctx.filter);
    if (!(ctx.prefs.types[leftPaneTypeKey(ws.path, doc.type)] ?? true)) return false;
    return sectionAncestors(doc.sectionPath).every(
      (section) => ctx.prefs.sections[leftPaneSectionKey(ws.path, doc.type, section)] ?? true,
    );
  }
  return false;
}
