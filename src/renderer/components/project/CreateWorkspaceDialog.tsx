/**
 * New-workspace wizard (创建是人的手势 — agents never create workspaces).
 * Layout v2: every workspace is a peer `.iris/<name>/` of the default
 * workspace — no parent, no nesting — and always starts with the four
 * typed folders, so it is visible in the lens immediately.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { pipeline } from '@renderer/cpu';
import { useProject } from '@renderer/stores/project-store';
import { validateWorkspaceName, workspaceRootPath } from '@shared/layout';
import { Button } from '@renderer/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@renderer/components/ui/dialog';
import { Input } from '@renderer/components/ui/input';

export function CreateWorkspaceDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}): JSX.Element | null {
  const { t } = useTranslation();
  const { scan } = useProject();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!scan || scan.layoutError || scan.workspaces.length === 0) return null;

  const trimmed = name.trim();
  const nameError = trimmed === '' ? null : validateWorkspaceName(trimmed);

  const close = (): void => {
    setName('');
    setError(null);
    setBusy(false);
    onClose();
  };

  const create = async (): Promise<void> => {
    if (!trimmed || nameError || busy) return;
    setBusy(true);
    setError(null);
    try {
      await pipeline.dispatch('workspace.create', { name: trimmed });
      close();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('project.newWorkspace')}</DialogTitle>
          <DialogDescription>{t('project.workspaceDescription')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" htmlFor="create-workspace-name">
            {t('project.workspaceName')}
          </label>
          <Input
            id="create-workspace-name"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void create()}
            placeholder={t('project.reservedNames')}
            aria-invalid={nameError !== null}
          />
          <p className="text-[11px] text-muted-foreground">
            {trimmed ? `${workspaceRootPath(trimmed)}/` : t('project.standardDescription')}
          </p>
          {nameError === 'reserved' && (
            <p className="text-xs text-destructive">{t('project.reservedNames')}</p>
          )}
          {nameError === 'invalid' && (
            <p className="text-xs text-destructive">{t('project.workspaceNameInvalid')}</p>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => void create()} disabled={!trimmed || nameError !== null || busy}>
            {t('common.create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
