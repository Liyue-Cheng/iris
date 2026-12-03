/**
 * Title-bar warning indicator. An icon left of the theme button that appears
 * while any health warning exists. Clicking it lists every warning with its
 * actions (retry, copy details, dismiss). Most degradations do not block work,
 * so nothing here interrupts the user on its own. Once every warning is
 * dismissed the icon stays, muted and without a badge, so dismissed warnings
 * remain reachable; it disappears only when all problems are resolved. The
 * full list lives in the health dialog (./health-dialog.tsx).
 */
import { useTranslation } from 'react-i18next';
import { ChevronRight, Copy, Eye, EyeOff, RefreshCw, TriangleAlert } from 'lucide-react';
import { Button } from './button';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './dropdown-menu';
import { healthStore, useHealthIssues, type HealthIssue } from '@renderer/stores/health-store';
import { writeClipboardText } from '@renderer/lib/clipboard';
import { cn } from '@renderer/lib/utils';
import type { HealthDomain } from '@shared/app-error';

const HEALTH_LABEL: Record<HealthDomain, string> = {
  system: 'health.system',
  'project-watcher': 'health.projectWatcher',
  'project-projection': 'health.projectProjection',
  'git-watcher': 'health.gitWatcher',
  'git-projection': 'health.gitProjection',
  'session-projection': 'health.sessionProjection',
  'prompt-projection': 'health.promptProjection',
};

function issueDetails(issue: HealthIssue, label: string): string {
  const { error } = issue;
  return [
    `${label}: ${error.message}`,
    `domain=${issue.domain} code=${error.code} occurrences=${issue.occurrences}`,
    `firstSeen=${new Date(issue.firstSeenAt).toISOString()} lastSeen=${new Date(issue.lastSeenAt).toISOString()}`,
    ...(error.incidentId ? [`incident=${error.incidentId}`] : []),
  ].join('\n');
}

export function HealthIssueRow({ issue }: { issue: HealthIssue }): JSX.Element {
  const { t } = useTranslation();
  const label = t(HEALTH_LABEL[issue.domain]);
  const action = 'h-6 w-6 shrink-0';

  return (
    <li
      className={cn(
        'flex items-start gap-2 rounded px-2 py-1.5 text-xs',
        issue.dismissed && 'opacity-55',
      )}
    >
      <TriangleAlert
        className={cn(
          'mt-0.5 h-3.5 w-3.5 shrink-0',
          issue.dismissed
            ? 'text-muted-foreground'
            : issue.domain === 'system' ? 'text-destructive' : 'text-[var(--rp-gold)]',
        )}
      />
      <div className="min-w-0 flex-1">
        <div className="font-medium">{label}</div>
        <div className="break-words text-muted-foreground">{issue.error.message}</div>
        {issue.occurrences > 1 && (
          <div className="text-muted-foreground">
            {t('health.occurrences', { count: issue.occurrences })}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center">
        {issue.retry && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className={action}
                disabled={issue.state === 'recovering'}
                aria-label={t('health.retry')}
                onClick={() => void healthStore.retry(issue)}
              >
                <RefreshCw className={issue.state === 'recovering' ? 'animate-spin' : ''} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('health.retry')}</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className={action}
              aria-label={t('health.copy')}
              onClick={() => void writeClipboardText(issueDetails(issue, label))}
            >
              <Copy />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t('health.copy')}</TooltipContent>
        </Tooltip>
        {issue.dismissed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className={action}
                aria-label={t('health.restore')}
                onClick={() => healthStore.restore(issue.key)}
              >
                <Eye />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('health.restore')}</TooltipContent>
          </Tooltip>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className={action}
                aria-label={t('health.dismiss')}
                onClick={() => healthStore.dismiss(issue.key)}
              >
                <EyeOff />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('health.dismiss')}</TooltipContent>
          </Tooltip>
        )}
      </div>
    </li>
  );
}

export function HealthIndicator({ onOpenAll }: { onOpenAll: () => void }): JSX.Element | null {
  const { t } = useTranslation();
  const issues = useHealthIssues();
  const active = issues.filter((issue) => !issue.dismissed);
  if (issues.length === 0) return null;
  const quiet = active.length === 0;
  const severe = active.some((issue) => issue.domain === 'system');
  const tooltip = quiet
    ? t('health.dismissedCount', { count: issues.length })
    : t('health.activeCount', { count: active.length });

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="relative"
              aria-label={tooltip}
            >
              <TriangleAlert
                className={quiet ? 'text-muted-foreground/60' : severe ? 'text-destructive' : 'text-[var(--rp-gold)]'}
              />
              {!quiet && (
              <span
                  className={cn(
                    'pointer-events-none absolute right-0.5 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-0.5 text-[9px] font-semibold leading-none text-[var(--rp-base)]',
                    severe ? 'bg-destructive' : 'bg-[var(--rp-gold)]',
                  )}
                >
                  {active.length > 9 ? '9+' : active.length}
                </span>
              )}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{tooltip}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-[22rem] max-w-[90vw] p-1">
        <div className="flex items-center justify-between gap-2 pr-1">
          <DropdownMenuLabel className="text-xs">{t('health.title')}</DropdownMenuLabel>
          {!quiet && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => healthStore.dismiss()}
            >
              {t('health.dismissAll')}
            </Button>
          )}
        </div>
        <DropdownMenuSeparator />
        <ul className="max-h-[60vh] overflow-y-auto">
          {[...active, ...issues.filter((issue) => issue.dismissed)].map((issue) => (
            <HealthIssueRow key={issue.key} issue={issue} />
          ))}
        </ul>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="text-xs" onSelect={onOpenAll}>
          {t('health.openAll')}
          <ChevronRight className="ml-auto h-3.5 w-3.5" />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
