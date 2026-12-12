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
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  Bell,
  Blocks,
  FileText,
  FolderCog,
  Info,
  Palette,
  Rocket,
  ScrollText,
  SlidersHorizontal,
  SquareTerminal,
  Wrench,
  X,
} from 'lucide-react';
import { DialogOverlay, DialogPortal } from '@renderer/components/ui/dialog';
import { OverflowTooltip } from '@renderer/components/ui/tooltip';
import { IrisMark } from '@renderer/components/layout/IrisMark';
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
      { id: 'agents', icon: Rocket, labelKey: 'settings.agents' },
      { id: 'iris-agent', icon: Blocks, labelKey: 'settings.irisAgent' },
      { id: 'notifications', icon: Bell, labelKey: 'settings.notifications' },
      { id: 'advanced', icon: SlidersHorizontal, labelKey: 'settings.advanced' },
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
        'flex min-h-9 w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left text-[13px] leading-[17px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-40 max-lg:gap-2.5 max-lg:px-2',
        active
          ? 'bg-primary/[0.11] font-semibold text-[color:color-mix(in_srgb,var(--primary)_78%,var(--foreground))]'
          : 'text-foreground/80 hover:bg-foreground/5 hover:text-foreground',
      )}
    >
      <Icon aria-hidden className={cn('size-[17px] shrink-0', !active && 'text-foreground/60')} strokeWidth={active ? 2 : 1.7} />
      <span>{label}</span>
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
  const title = useRef<HTMLHeadingElement>(null);

  // An error belongs to the page that produced it.
  useEffect(() => setErrorMsg(null), [active, isOpen]);

  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={(next) => { if (!next) closeSettings(); }}>
      <DialogPortal>
        <DialogOverlay className="bg-black/25 backdrop-blur-[3px]" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            // Announce the dialog before its categories, regardless of the last page.
            event.preventDefault();
            title.current?.focus();
          }}
          onEscapeKeyDown={(event) => {
              if (event.isComposing || event.keyCode === 229) {
                event.preventDefault();
                return;
              }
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
          className="iris-dialog-content fixed left-1/2 top-1/2 z-50 flex h-[min(760px,90vh)] w-[min(1000px,95vw)] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl bg-background text-foreground shadow-2xl ring-1 ring-foreground/10 outline-none"
        >
          <nav
            aria-label={t('settings.categories')}
            className="flex w-[clamp(184px,22vw,224px)] shrink-0 flex-col gap-6 overflow-y-auto border-r border-foreground/[0.08] bg-shell px-3.5 pb-4 pt-7 max-lg:px-2.5 [@media(max-height:690px)]:gap-3 [@media(max-height:690px)]:py-3"
          >
            <DialogPrimitive.Title ref={title} tabIndex={-1} className="flex items-center gap-2.5 px-2 text-[17px] font-semibold outline-none">
              <IrisMark className="size-8 rounded-lg shadow-sm" />
              {t('settings.title')}
            </DialogPrimitive.Title>
            {NAV.map((group) => (
              <div key={group.scope} className="space-y-0.5">
                <div className="mb-1.5 flex items-baseline gap-1.5 px-3 text-[11px] font-semibold tracking-wide text-foreground/65 max-lg:px-2">
                  <span className="shrink-0">{group.scope === 'app' ? t('settings.scopeApp') : t('settings.scopeProject')}</span>
                  {group.scope === 'project' && (
                    <OverflowTooltip content={projectOpen ? projectName : undefined}>
                      <span className="truncate font-normal tracking-normal">
                        · {projectOpen && projectName ? projectName : t('settings.noProjectOpen')}
                      </span>
                    </OverflowTooltip>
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
            <div className="mt-auto border-t border-foreground/10 pt-3">
              <NavItem icon={Info} label={t('settings.about')} active={active === 'about'} onClick={() => setCategory('about')} />
            </div>
          </nav>

          <div className="relative flex min-w-0 flex-1 flex-col">
            <DialogPrimitive.Close
              aria-label={t('settings.close')}
              className="absolute right-3.5 top-3.5 z-10 inline-flex size-7 items-center justify-center rounded-full text-foreground/60 outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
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
            <main key={active} className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]">
              <div className="mx-auto w-full max-w-[744px] px-10 pb-12 pt-7 max-lg:pl-5">
                <CategoryPanel categoryId={active} setError={setErrorMsg} />
              </div>
            </main>
          </div>
        </DialogPrimitive.Content>
      </DialogPortal>
    </DialogPrimitive.Root>
  );
}
