import { useTranslation } from 'react-i18next';
import type { FilenameReferenceFile, StructurePreview } from '@shared/filename-maintenance';

export function ReferenceChanges({ files, expanded = false }: {
  files: FilenameReferenceFile[];
  expanded?: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  return <details className="text-xs" open={expanded}>
    <summary className="cursor-pointer">{t('maintenance.affected', { count: files.length })}</summary>
    <div className="mt-2 space-y-3">{files.map(file => <details key={file.from}>
      <summary className="cursor-pointer break-all">{file.from}{file.to !== file.from && ` → ${file.to}`} ({file.references.length})</summary>
      <ul className="mt-2 space-y-1 pl-4">{file.references.map(ref => <li key={ref.start} className="break-all font-mono">
        <del className="text-destructive">{ref.before}</del> → <ins className="text-primary">{ref.after}</ins>
      </li>)}</ul>
    </details>)}</div>
  </details>;
}

export function MoveDetails({ preview }: { preview: StructurePreview }): JSX.Element {
  const { t } = useTranslation();
  return <div className="max-h-[55vh] space-y-4 overflow-y-auto text-sm">
    {preview.paths.map(p => <div key={p.from} className="space-y-1 rounded-md border bg-muted/30 p-3">
      <div className="break-all font-mono text-xs text-muted-foreground">{p.from}</div>
      <div className="break-all font-mono text-xs font-medium">→ {p.to}</div>
      {!!p.folders && <div className="text-xs text-muted-foreground">
        {t('maintenance.moveContents', { files: p.files, folders: p.folders })}
      </div>}
    </div>)}
    <ReferenceChanges files={preview.files} expanded />
    {!!preview.unscanned.length && <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">{t('maintenance.unscanned', { count: preview.unscanned.length })}</summary>
      {preview.unscanned.map(path => <p className="break-all" key={path}>{path}</p>)}
    </details>}
  </div>;
}
