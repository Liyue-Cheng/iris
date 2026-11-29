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
import { pipeline } from '@renderer/cpu';
import { projectStore, useProject } from '@renderer/stores/project-store';
import { sectionAncestors, sectionDirPath } from '@shared/layout';
import { Button } from '@renderer/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@renderer/components/ui/dialog';
import { Input } from '@renderer/components/ui/input';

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
  const { t: tr } = useTranslation();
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
    if (!title.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = (await pipeline.dispatch('doc.create', {
        workspacePath: t.workspacePath,
        type: t.type,
        title: title.trim(),
        ...(sectionPath ? { sectionPath } : {}),
        ...(formatChoice && format === 'html' ? { format } : {}),
      })) as { path: string };
      close();
      if (t.destination === 'collection') {
        await projectStore.rescan();
        void projectStore.selectCollectionDoc(result.path);
      } else {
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
          placeholder={tr('project.title')}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void create()}
        />
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" htmlFor="create-doc-section">
            {tr('project.section')}
          </label>
          <select
            id="create-doc-section"
            value={sectionPath}
            onChange={(e) => setSection(e.target.value)}
            className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <option value="" className="bg-popover">
              {tr('project.sectionRoot')}
            </option>
            {knownSections.map((path) => (
              <option key={path} value={path} className="bg-popover">
                {path}
              </option>
            ))}
          </select>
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
          <Button onClick={() => void create()} disabled={!title.trim() || busy}>
            {tr('common.create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
