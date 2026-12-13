import { describe, expect, it } from 'vitest';
import type { DocType, IrisDoc, IrisWorkspace } from '@shared/types';
import { anchorShownInTree, type LensVisibilityContext } from './lens-visibility';
import {
  leftPaneSectionKey,
  leftPaneTypeKey,
  type LeftPaneProjectPrefs,
} from './left-pane-prefs';

function doc(workspacePath: string, type: DocType, name: string, sectionPath = '', status: string | null = 'Todo'): IrisDoc {
  const dir = sectionPath ? `${type}/${sectionPath}` : type;
  return {
    path: `${workspacePath}/${dir}/${name}.md`,
    name: `${name}.md`,
    type,
    workspacePath,
    sectionPath,
    title: null,
    status,
    frontmatter: null,
    frontmatterBroken: false,
    todos: [],
    mtimeMs: 0,
  };
}

function workspace(path: string, isDefault: boolean, docs: IrisDoc[]): IrisWorkspace {
  return { path, name: path.split('/').at(-1) ?? path, isDefault, docs, sections: [] } as unknown as IrisWorkspace;
}

const DEFAULT = '.iris/default';
const SPIKE = '.iris/spike';
const login = doc(DEFAULT, 'issue', 'login');
const nested = doc(DEFAULT, 'issue', 'nested', 'auth/oauth');
const backlogReport = doc(DEFAULT, 'report', 'old', '', 'Backlog');
const spikeDoc = doc(SPIKE, 'issue', 'probe');
const workspaces = [
  workspace(DEFAULT, true, [login, nested, backlogReport]),
  workspace(SPIKE, false, [spikeDoc]),
];

function ctx(
  over: Partial<Omit<LensVisibilityContext, 'prefs'>> & { prefs?: Partial<LeftPaneProjectPrefs> } = {},
): LensVisibilityContext {
  const { prefs, ...rest } = over;
  return {
    treeShown: true,
    mode: 'documents',
    filter: '',
    workspaces,
    ...rest,
    prefs: { workspaces: {}, types: {}, sections: {}, directories: {}, quickAccess: {}, ...prefs },
  };
}

const docAnchor = (d: IrisDoc) => ({ kind: 'document' as const, path: d.path });
const hubAnchor = (path: string) => ({ kind: 'workspace' as const, path });

describe('anchorShownInTree', () => {
  it('shows documents and the default hub with everything unfolded', () => {
    expect(anchorShownInTree(docAnchor(login), ctx())).toBe(true);
    expect(anchorShownInTree(docAnchor(nested), ctx())).toBe(true);
    expect(anchorShownInTree(hubAnchor(DEFAULT), ctx())).toBe(true);
  });

  it('peer workspaces start folded; opening one shows its rows', () => {
    expect(anchorShownInTree(docAnchor(spikeDoc), ctx())).toBe(false);
    expect(anchorShownInTree(hubAnchor(SPIKE), ctx())).toBe(false);
    const open = ctx({ prefs: { workspaces: { [SPIKE]: true } } });
    expect(anchorShownInTree(docAnchor(spikeDoc), open)).toBe(true);
    expect(anchorShownInTree(hubAnchor(SPIKE), open)).toBe(true);
  });

  it('a folded workspace, type or ancestor section hides the document', () => {
    expect(anchorShownInTree(docAnchor(login), ctx({ prefs: { workspaces: { [DEFAULT]: false } } }))).toBe(false);
    const typeFolded = ctx({ prefs: { types: { [leftPaneTypeKey(DEFAULT, 'issue')]: false } } });
    expect(anchorShownInTree(docAnchor(login), typeFolded)).toBe(false);
    // The hub row sits above the type sections and stays.
    expect(anchorShownInTree(hubAnchor(DEFAULT), typeFolded)).toBe(true);
    const outerFolded = ctx({ prefs: { sections: { [leftPaneSectionKey(DEFAULT, 'issue', 'auth')]: false } } });
    expect(anchorShownInTree(docAnchor(nested), outerFolded)).toBe(false);
    expect(anchorShownInTree(docAnchor(login), outerFolded)).toBe(true);
  });

  it('files / Git mode or a missing tree hides everything', () => {
    expect(anchorShownInTree(docAnchor(login), ctx({ mode: 'files' }))).toBe(false);
    expect(anchorShownInTree(hubAnchor(DEFAULT), ctx({ mode: 'git' }))).toBe(false);
    expect(anchorShownInTree(docAnchor(login), ctx({ treeShown: false }))).toBe(false);
  });

  it('the text filter keeps matches and unfolds them, drops the rest', () => {
    const folded = { types: { [leftPaneTypeKey(DEFAULT, 'issue')]: false } };
    expect(anchorShownInTree(docAnchor(login), ctx({ filter: 'log', prefs: folded }))).toBe(true);
    expect(anchorShownInTree(docAnchor(login), ctx({ filter: 'zzz' }))).toBe(false);
    // A section-name hit keeps the documents inside it.
    expect(anchorShownInTree(docAnchor(nested), ctx({ filter: 'oauth' }))).toBe(true);
    // A hit unfolds a peer workspace for the duration of the search.
    expect(anchorShownInTree(docAnchor(spikeDoc), ctx({ filter: 'probe' }))).toBe(true);
  });

  it('documents the lens leaves out are never shown', () => {
    expect(anchorShownInTree(docAnchor(backlogReport), ctx())).toBe(false);
    expect(anchorShownInTree({ kind: 'document', path: '.iris/default/issue/gone.md' }, ctx())).toBe(false);
  });
});
