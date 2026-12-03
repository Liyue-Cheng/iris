/**
 * Every current health warning, dismissed ones included, so dismissing in the
 * title bar never hides a warning for good. Entries leave only when resolved.
 * Opened from the title-bar health indicator; warnings are status, not
 * settings, so this is its own dialog rather than a settings category.
 */
import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { healthStore, useHealthIssues } from '@renderer/stores/health-store';
import { Button } from './button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './dialog';
import { HealthIssueRow } from './health-indicator';

let open = false;
const subs = new Set<() => void>();
const emit = (): void => subs.forEach((cb) => cb());

export function openHealthDialog(): void {
  open = true;
  emit();
}

function closeHealthDialog(): void {
  open = false;
  emit();
}

function Group({
  heading,
  empty,
  action,
  children,
}: {
  heading: string;
  empty: string | null;
  action?: { label: string; run: () => void };
  children: JSX.Element[];
}): JSX.Element {
  return (
    <section>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-foreground">{heading}</h3>
        {action && (
          <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={action.run}>
            {action.label}
          </Button>
        )}
      </div>
      <div className="rounded-lg border border-subtle bg-card">
        {empty ? (
          <p className="px-3 py-4 text-center text-xs text-muted-foreground">{empty}</p>
        ) : (
          <ul className="divide-y divide-subtle p-1">{children}</ul>
        )}
      </div>
    </section>
  );
}

export function HealthDialog(): JSX.Element {
  const { t } = useTranslation();
  const isOpen = useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => {
        subs.delete(cb);
      };
    },
    () => open,
  );
  const issues = useHealthIssues();
  const active = issues.filter((issue) => !issue.dismissed);
  const dismissed = issues.filter((issue) => issue.dismissed);

  return (
    <Dialog open={isOpen} onOpenChange={(next) => { if (!next) closeHealthDialog(); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('health.title')}</DialogTitle>
          <DialogDescription>{t('health.panelDescription')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          <Group
            heading={`${t('health.activeGroup')} (${active.length})`}
            empty={active.length === 0 ? t('health.noActive') : null}
            {...(active.length > 0 ? { action: { label: t('health.dismissAll'), run: () => healthStore.dismiss() } } : {})}
          >
            {active.map((issue) => <HealthIssueRow key={issue.key} issue={issue} />)}
          </Group>
          <Group
            heading={`${t('health.dismissedGroup')} (${dismissed.length})`}
            empty={dismissed.length === 0 ? t('health.noDismissed') : null}
            {...(dismissed.length > 0 ? { action: { label: t('health.restoreAll'), run: () => healthStore.restore() } } : {})}
          >
            {dismissed.map((issue) => <HealthIssueRow key={issue.key} issue={issue} />)}
          </Group>
        </div>
      </DialogContent>
    </Dialog>
  );
}
