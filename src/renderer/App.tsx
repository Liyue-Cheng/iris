import { TooltipProvider } from '@renderer/components/ui/tooltip';
import { TitleBar } from '@renderer/components/layout/TitleBar';
import { ThreePane } from '@renderer/components/layout/ThreePane';
import { CreateDocDialog } from '@renderer/components/doc/CreateDocDialog';
import { DeleteDocDialog } from '@renderer/components/doc/DeleteDocDialog';
import {
  ActionDialog,
  AlertDialog,
  ConfirmDialog,
} from '@renderer/components/ui/confirm-dialog';
import { CommandConfirmDialog } from '@renderer/components/ui/command-confirm-dialog';
import { NotificationHost } from '@renderer/components/ui/notification-host';
import { AppErrorBoundary } from '@renderer/components/ui/error-boundary';
import { SettingsDialog } from '@renderer/components/settings/SettingsDialog';
import { FilenameMaintenanceDialog } from '@renderer/components/settings/FilenameMaintenanceDialog';
import { HealthDialog } from '@renderer/components/ui/health-dialog';
import { WelcomeView } from '@renderer/components/project/WelcomeView';
import { useProject } from '@renderer/stores/project-store';
import { usePaneStyle } from '@renderer/stores/settings-store';
import { showsTitleBar } from '@renderer/lib/pane-layout';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export function App(): JSX.Element {
  const { t } = useTranslation();
  const { phase, scan } = useProject();
  // In the 'columns' pane style the title row lives inside the left and right
  // columns (issue 2026-12-09-实现新的布局方式). The single-surface states —
  // switching a project, the no-project welcome page — have no columns to
  // hold it, so they keep the full-width bar.
  const paneStyle = usePaneStyle();
  const titleBar = showsTitleBar(paneStyle) || phase === 'opening' || !scan;

  return (
    <AppErrorBoundary>
    <TooltipProvider delayDuration={400} skipDelayDuration={0} disableHoverableContent>
      <div className="flex h-full flex-col">
        {titleBar && <TitleBar />}
        <div className="min-h-0 flex-1">
          {phase === 'opening' ? (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {t('app.switchingProject')}
            </div>
          ) : scan ? (
            <ThreePane />
          ) : (
            <WelcomeView />
          )}
        </div>
      </div>
      {/* Settings is a modal over the workspace (2026-12-02): the panes stay
          mounted so terminals/editor survive and appearance changes show live. */}
      <SettingsDialog />
      <FilenameMaintenanceDialog />
      <HealthDialog />
      <CreateDocDialog />
      <DeleteDocDialog />
      <ConfirmDialog />
      <AlertDialog />
      <ActionDialog />
      <CommandConfirmDialog />
      <NotificationHost />
    </TooltipProvider>
    </AppErrorBoundary>
  );
}
