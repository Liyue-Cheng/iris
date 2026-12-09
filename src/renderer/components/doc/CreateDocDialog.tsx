/**
 * "New doc" dialog. Opened from a type section's or a section's + button in
 * the lens tree. The verb is the doc.create instruction (date-prefixed names
 * in issue/ and report/, collision-safe in main); the new doc is selected on
 * success and the tree lights up via the watcher loop. The section is picked
 * from a dropdown of the sections that already exist in that workspace + type
 * (or the type root); new sections are created from the lens context menus.
 */
import { useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { DocType } from '@shared/types';
import type { DocFormat } from '@shared/html-doc';
import { placeholderTitleFor } from '@shared/document-title';
import { normalizeSystemLocale } from '@shared/i18n/locale';
import { pipeline } from '@renderer/cpu';
import { projectStore, useProject } from '@renderer/stores/project-store';
import { sectionAncestors, sectionDirPath, sectionLeafName } from '@shared/layout';
import { ChevronsUpDown, Folder, FolderRoot } from 'lucide-react';
import { Button } from '@renderer/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@renderer/components/ui/dialog';
import { Input } from '@renderer/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu';

interface CreateTarget {
  workspacePath: string;
  type: DocType;
  /** Preselected section ('' / absent = type root). */
  sectionPath?: string;
  destination?: 'main' | 'collection';
}

let target: CreateTarget | null = null;
const subs = new Set<() => void>();

export function openCreateDialog(t: CreateTarget): void {
  target = t;
  subs.forEach((cb) => cb());
}

function useTarget(): CreateTarget | null {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => {
        subs.delete(cb);
      };
    },
    () => target,
  );
}

export function CreateDocDialog(): JSX.Element | null {
  const t = useTarget();
  const { t: tr, i18n } = useTranslation();
  const locale = normalizeSystemLocale(i18n.resolvedLanguage);
  const [title, setTitle] = useState('');
  const [format, setFormat] = useState<DocFormat>('markdown');
  const [section, setSection] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastTarget, setLastTarget] = useState<CreateTarget | null>(null);
  const { scan } = useProject();
  if (t !== lastTarget) {
    setLastTarget(t);
    setSection(t?.sectionPath ?? '');
  }
  const knownSections = useMemo(() => {
    if (!t || !scan) return [];
    const ws = scan.workspaces.find((candidate) => candidate.path === t.workspacePath);
    const out = new Set<string>();
    for (const section of ws?.sections ?? []) {
      if (section.type === t.type) out.add(section.path);
    }
    for (const doc of ws?.docs ?? []) {
      if (doc.type === t.type) sectionAncestors(doc.sectionPath).forEach((path) => out.add(path));
    }
    return [...out].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [t, scan]);

  if (!t) return null;
  // A preselected section that has since disappeared falls back to the root.
  const sectionPath = section === '' || knownSections.includes(section) ? section : '';
  // HTML pages are created only in report/ (issues and status docs stay
  // Markdown); main enforces the same rule.
  const formatChoice = t.type === 'report';

  const close = (): void => {
    target = null;
    setTitle('');
    setFormat('markdown');
    setSection('');
    setError(null);
    setBusy(false);
    subs.forEach((cb) => cb());
  };

  const create = async (): Promise<void> => {
    if (busy) return;
    // Bound to the project the dialog was submitted in: a create that lands
    // after a project switch must not navigate the other project.
    const scope = projectStore.actionScope();
    if (!scope) return;
    setBusy(true);
    setError(null);
    try {
      const result = (await pipeline.dispatch('doc.create', {
        workspacePath: t.workspacePath,
        type: t.type,
        title: title.trim(),
        locale,
        ...(sectionPath ? { sectionPath } : {}),
        ...(formatChoice && format === 'html' ? { format } : {}),
        expectedScope: scope,
      })) as { path: string };
      close();
      if (!projectStore.isActionCurrent(scope)) return;
      if (t.destination === 'collection') {
        await projectStore.rescanScope(scope);
        if (projectStore.isActionCurrent(scope)) void projectStore.selectCollectionDoc(result.path);
      } else {
        // Selecting reveals the document in the left pane — at once if the
        // watcher already projected it, else when the snapshot containing it
        // lands (reveal intent).
        void projectStore.selectDoc(result.path);
      }
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {tr('project.newDocument', { type: t.type })}
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {sectionDirPath(t.workspacePath, t.type, sectionPath)}/
            </span>
          </DialogTitle>
        </DialogHeader>
        <Input
          autoFocus
          placeholder={placeholderTitleFor(locale)}
          aria-label={tr('project.title')}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void create()}
        />
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" htmlFor="create-doc-section">
            {tr('project.section')}
          </label>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                id="create-doc-section"
                type="button"
                className="flex h-9 w-full items-center gap-2 rounded-md border border-input bg-transparent px-3 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-muted"
              >
                {sectionPath === '' ? (
                  <FolderRoot className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1 truncate">{sectionPath === '' ? t.type : sectionPath}</span>
                <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="max-h-72 w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto"
            >
              <DropdownMenuRadioGroup value={sectionPath} onValueChange={setSection}>
                <DropdownMenuRadioItem value="" className="gap-2">
                  <FolderRoot className="h-3.5 w-3.5 text-muted-foreground" />
                  <span className="truncate">{t.type}</span>
                </DropdownMenuRadioItem>
                {knownSections.map((path) => (
                  <DropdownMenuRadioItem key={path} value={path}>
                    <span
                      className="flex min-w-0 items-center gap-2"
                      style={{ paddingLeft: (sectionAncestors(path).length - 1) * 12 }}
                    >
                      <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{sectionLeafName(path)}</span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {formatChoice && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted-foreground">{tr('project.documentFormat')}</span>
            {(['markdown', 'html'] as const).map((value) => (
              <Button
                key={value}
                size="sm"
                variant={format === value ? 'secondary' : 'ghost'}
                className="h-7"
                aria-pressed={format === value}
                onClick={() => setFormat(value)}
              >
                {value === 'html' ? tr('project.formatHtml') : tr('project.formatMarkdown')}
              </Button>
            ))}
          </div>
        )}
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {tr('common.cancel')}
          </Button>
          <Button onClick={() => void create()} disabled={busy}>
            {tr('common.create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
