/**
 * Confirmation for one project toolbar command. Everything shown comes from
 * the main process, read from the settings file on disk; the dialog only
 * reports the person's answer for that one request.
 *
 * Cancel is the default: it holds initial focus, and closing or Esc cancel.
 */
import { useState, useSyncExternalStore } from 'react';
import type { ProjectCommandConfirmation } from '@shared/types';
import { visibleText } from '@shared/visible-text';
import { Button } from '@renderer/components/ui/button';
import { Checkbox } from '@renderer/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@renderer/components/ui/dialog';
import { translate } from '@renderer/i18n';

export type CommandConfirmResult = 'cancel' | 'once' | 'remember';

interface Request {
  confirmation: ProjectCommandConfirmation;
  resolve: (result: CommandConfirmResult) => void;
}

let queue: Request[] = [];
const subs = new Set<() => void>();
const emit = (): void => subs.forEach((cb) => cb());

export function commandConfirmDialog(confirmation: ProjectCommandConfirmation): Promise<CommandConfirmResult> {
  return new Promise((resolve) => {
    queue = [...queue, { confirmation, resolve }];
    emit();
  });
}

function Row({ label, children }: { label: string; children: React.ReactNode }): JSX.Element {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

function Body({ request }: { request: Request }): JSX.Element {
  const { confirmation } = request;
  const [remember, setRemember] = useState(false);
  const settle = (result: CommandConfirmResult): void => {
    if (queue[0] !== request) return;
    queue = queue.slice(1);
    emit();
    request.resolve(result);
  };
  const terminal = translate(
    confirmation.terminal === 'iris' ? 'projectSettings.irisTerminal' : 'projectSettings.systemTerminal',
  );

  return (
    <Dialog open onOpenChange={(open) => !open && settle('cancel')}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {translate('projectSettings.confirmTitle', { description: visibleText(confirmation.description) })}
          </DialogTitle>
        </DialogHeader>
        {confirmation.legacyNotice && (
          <p className="text-sm text-muted-foreground">{translate('projectSettings.confirmLegacy')}</p>
        )}
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
          <Row label={translate('projectSettings.command')}>
            <pre
              tabIndex={0}
              className="max-h-[30vh] overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted/60 p-2 font-mono text-xs"
            >
              {visibleText(confirmation.command)}
            </pre>
          </Row>
          <Row label={translate('projectSettings.confirmCwd')}>
            <span className="font-mono text-xs">{visibleText(confirmation.cwd)}</span>
          </Row>
          <Row label={translate('projectSettings.terminal')}>
            {terminal}
          </Row>
          {confirmation.terminal === 'iris' && (
            <Row label={translate('projectSettings.repeat')}>
              {translate(confirmation.repeat === 'restart' ? 'projectSettings.restart' : 'projectSettings.openNew')}
            </Row>
          )}
          {confirmation.stops !== null && (
            <Row label={translate('projectSettings.confirmStops')}>
              <span className="font-mono text-xs">{visibleText(confirmation.stops)}</span>
            </Row>
          )}
        </dl>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            className="mt-0.5"
            checked={remember}
            disabled={!confirmation.canRemember}
            onCheckedChange={setRemember}
          />
          <span>
            {translate('projectSettings.confirmRemember')}
            <span className="block text-xs text-muted-foreground">
              {translate(confirmation.canRemember
                ? 'projectSettings.confirmRememberHint'
                : 'projectSettings.confirmRememberUnavailable')}
            </span>
          </span>
        </label>
        <DialogFooter>
          <Button variant="ghost" autoFocus onClick={() => settle('cancel')}>
            {translate('dialog.defaultCancel')}
          </Button>
          <Button onClick={() => settle(remember ? 'remember' : 'once')}>
            {translate(remember ? 'projectSettings.confirmRememberRun' : 'projectSettings.confirmRunOnce')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CommandConfirmDialog(): JSX.Element | null {
  const request = useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => {
        subs.delete(cb);
      };
    },
    () => queue[0] ?? null,
  );
  // Keyed by token so the checkbox never carries over to the next command.
  return request ? <Body key={request.confirmation.token} request={request} /> : null;
}
