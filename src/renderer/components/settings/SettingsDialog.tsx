/**
 * Settings dialog — a large modal over the workspace.
 *
 * Why a modal (2026-12-02 rewrite, replacing the full-page "settings view"):
 * the three panes stay mounted while settings are open, so terminals and the
 * editor are never torn down, and appearance changes are visible live behind
 * a light overlay.
 *
 * Information architecture:
 * - Navigation is grouped by scope: application (machine-level settings) and
 *   current project (files inside the project). Project entries are disabled
 *   until a project is open.
 * - Health warnings are NOT settings; they live in the title-bar health dialog.
 * - Each category is its own file in this folder, built from ./primitives.
 *
 * Extending (for the next agent): add a SettingsCategoryId + NAV entry and a
 * case in CategoryPanel. New persisted fields first go into Settings +
 * DEFAULT_SETTINGS + validateSettings (src/main/settings-manager.ts).
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  Bell,
  Bot,
  FileText,
  FolderCog,
  Info,
  KeyRound,
  Palette,
  ScrollText,
  SquareTerminal,
  Wrench,
  X,
} from 'lucide-react';
import { DialogOverlay, DialogPortal } from '@renderer/components/ui/dialog';
import { useProject } from '@renderer/stores/project-store';
import { editorStore } from '@renderer/stores/editor-store';
import { runUserAction } from '@renderer/lib/action-runtime';
import { translate } from '@renderer/i18n';
import { cn } from '@renderer/lib/utils';
import { AppearancePanel, EditorPanel } from './AppearancePanel';
import { AdvancedPanel, TerminalPanel } from './TerminalPanel';
import { AgentsPanel } from './AgentsPanel';
import { NotificationsPanel } from './NotificationsPanel';
import { IrisAgentPanel } from './IrisAgentPanel';
import { ProjectPanel } from './ProjectPanel';
import { PromptsPanel } from './PromptsPanel';
import { AboutPanel } from './AboutPanel';
import { MaintenancePanel } from './FilenameMaintenanceDialog';

export type SettingsCategoryId =
  | 'appearance'
  | 'editor'
  | 'terminal'
  | 'agents'
  | 'iris-agent'
  | 'notifications'
  | 'advanced'
  | 'project'
  | 'prompts'
  | 'maintenance'
  | 'about';

// ──────────────────────────────────────────────────────────────────
// Open/close state — module-level store, same pattern as CreateDocDialog.
// ──────────────────────────────────────────────────────────────────

let open = false;
let activeCategory: SettingsCategoryId = 'appearance';
const subs = new Set<() => void>();
const emit = (): void => subs.forEach((cb) => cb());
const subscribe = (cb: () => void): (() => void) => {
  subs.add(cb);
  return () => {
    subs.delete(cb);
  };
};

export function openSettings(category: SettingsCategoryId = activeCategory): void {
  // Some settings remount the editor (BlockEdit is fixed at editor creation),
  // so flush the current draft before the dialog can change them.
  void runUserAction(
    { title: translate('errors.settingsOpenFailed'), dedupeKey: 'settings:open' },
    async () => {
      const ready = await editorStore.flushBeforeSwitch('view-switch');
      if (!ready) return;
      activeCategory = category;
      open = true;
      emit();
    },
  );
}

export function closeSettings(): void {
  open = false;
  emit();
}

function setCategory(category: SettingsCategoryId): void {
  activeCategory = category;
  emit();
}

// ──────────────────────────────────────────────────────────────────
// Navigation
// ──────────────────────────────────────────────────────────────────

type NavLabelKey =
  | 'settings.appearance'
  | 'settings.editorGroup'
  | 'settings.terminal'
  | 'settings.agents'
  | 'settings.irisAgent'
  | 'settings.notifications'
  | 'settings.advanced'
  | 'projectSettings.toolbarActions'
  | 'settings.prompts'
  | 'maintenance.category';

const NAV: Array<{
  scope: 'app' | 'project';
  items: Array<{ id: SettingsCategoryId; icon: typeof Palette; labelKey: NavLabelKey }>;
}> = [
  {
    scope: 'app',
    items: [
      { id: 'appearance', icon: Palette, labelKey: 'settings.appearance' },
      { id: 'editor', icon: FileText, labelKey: 'settings.editorGroup' },
      { id: 'terminal', icon: SquareTerminal, labelKey: 'settings.terminal' },
      { id: 'agents', icon: Bot, labelKey: 'settings.agents' },
      { id: 'iris-agent', icon: KeyRound, labelKey: 'settings.irisAgent' },
      { id: 'notifications', icon: Bell, labelKey: 'settings.notifications' },
      { id: 'advanced', icon: Wrench, labelKey: 'settings.advanced' },
    ],
  },
  {
    scope: 'project',
    items: [
      { id: 'project', icon: FolderCog, labelKey: 'projectSettings.toolbarActions' },
      { id: 'prompts', icon: ScrollText, labelKey: 'settings.prompts' },
      { id: 'maintenance', icon: Wrench, labelKey: 'maintenance.category' },
    ],
  },
];

function NavItem({
  icon: Icon,
  label,
  active,
  disabled,
  onClick,
}: {
  icon: typeof Palette;
  label: string;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors disabled:pointer-events-none disabled:opacity-40',
        active
          ? 'bg-primary/10 font-medium text-foreground'
          : 'text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
    >
      <Icon className={cn('h-4 w-4 shrink-0', active && 'text-primary')} />
      <span className="truncate">{label}</span>
    </button>
  );
}

function CategoryPanel({
  categoryId,
  setError,
}: {
  categoryId: SettingsCategoryId;
  setError: (msg: string | null) => void;
}): JSX.Element {
  switch (categoryId) {
    case 'appearance':
      return <AppearancePanel setError={setError} />;
    case 'editor':
      return <EditorPanel setError={setError} />;
    case 'terminal':
      return <TerminalPanel setError={setError} />;
    case 'agents':
      return <AgentsPanel setError={setError} />;
    case 'iris-agent':
      return <IrisAgentPanel setError={setError} />;
    case 'notifications':
      return <NotificationsPanel setError={setError} />;
    case 'advanced':
      return <AdvancedPanel setError={setError} />;
    case 'project':
      return <ProjectPanel setError={setError} />;
    case 'prompts':
      return <PromptsPanel setError={setError} />;
    case 'maintenance':
      return <MaintenancePanel />;
    case 'about':
      return <AboutPanel />;
  }
}

function isTextField(element: Element | null): element is HTMLElement {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
  );
}

// ──────────────────────────────────────────────────────────────────
// Dialog
// ──────────────────────────────────────────────────────────────────

export function SettingsDialog(): JSX.Element {
  const { t } = useTranslation();
  const isOpen = useSyncExternalStore(subscribe, () => open);
  const active = useSyncExternalStore(subscribe, () => activeCategory);
  const { phase, scan } = useProject();
  const projectOpen = phase === 'ready' && (scan?.hasIris ?? false);
  const projectName = scan?.projectName;
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // An error belongs to the page that produced it.
  useEffect(() => setErrorMsg(null), [active, isOpen]);

  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={(next) => { if (!next) closeSettings(); }}>
      <DialogPortal>
        {/* Light overlay: theme and font changes stay visible behind the dialog. */}
        <DialogOverlay className="bg-black/25" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            // First Esc leaves a focused field (fields revert their own draft);
            // the next one closes the dialog.
            const focused = document.activeElement;
            if (isTextField(focused)) {
              event.preventDefault();
              window.setTimeout(() => {
                if (document.activeElement === focused) focused.blur();
              }, 0);
            }
          }}
          className="iris-dialog-content fixed left-1/2 top-1/2 z-50 flex h-[min(760px,88vh)] w-[min(1040px,94vw)] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border border-subtle bg-background text-foreground shadow-2xl outline-none"
        >
          <nav
            aria-label={t('settings.categories')}
            className="flex w-52 shrink-0 flex-col gap-4 overflow-y-auto border-r border-subtle bg-muted/30 px-3 py-4"
          >
            <DialogPrimitive.Title className="px-2.5 text-sm font-semibold">
              {t('settings.title')}
            </DialogPrimitive.Title>
            {NAV.map((group) => (
              <div key={group.scope} className="space-y-0.5">
                <div className="mb-1 flex items-baseline gap-1.5 px-2.5 text-[11px] font-medium text-muted-foreground">
                  <span className="shrink-0">{group.scope === 'app' ? t('settings.scopeApp') : t('settings.scopeProject')}</span>
                  {group.scope === 'project' && (
                    <span className="truncate font-normal opacity-80">
                      · {projectOpen && projectName ? projectName : t('settings.noProjectOpen')}
                    </span>
                  )}
                </div>
                {group.items.map((item) => (
                  <NavItem
                    key={item.id}
                    icon={item.icon}
                    label={t(item.labelKey)}
                    active={active === item.id}
                    disabled={group.scope === 'project' && !projectOpen}
                    onClick={() => setCategory(item.id)}
                  />
                ))}
              </div>
            ))}
            <div className="mt-auto border-t border-subtle pt-3">
              <NavItem icon={Info} label={t('settings.about')} active={active === 'about'} onClick={() => setCategory('about')} />
            </div>
          </nav>

          <div className="relative flex min-w-0 flex-1 flex-col">
            <DialogPrimitive.Close
              aria-label={t('settings.close')}
              className="absolute right-3 top-3 z-10 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </DialogPrimitive.Close>
            {errorMsg && (
              <div role="alert" className="flex shrink-0 items-start gap-2 border-b border-destructive/30 bg-destructive/10 py-2.5 pl-8 pr-14 text-xs text-destructive">
                <span className="min-w-0 flex-1 break-words">{errorMsg}</span>
                <button
                  type="button"
                  className="shrink-0 underline-offset-2 hover:underline"
                  onClick={() => setErrorMsg(null)}
                >
                  {t('common.close')}
                </button>
              </div>
            )}
            <main className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
              <div className="mx-auto w-full max-w-[720px] px-8 pb-12 pt-8">
                <CategoryPanel categoryId={active} setError={setErrorMsg} />
              </div>
            </main>
          </div>
        </DialogPrimitive.Content>
      </DialogPortal>
    </DialogPrimitive.Root>
  );
}
