/**
 * Shared building blocks for the settings dialog.
 *
 * One visual language for every panel:
 * - `PanelHeader`  — page title + one-line description.
 * - `SettingGroup` — optional section title, then ONE bordered card whose
 *   children are separated by hairlines. Cards never nest.
 * - `SettingRow`   — one setting. Compact controls (switch, segmented, menu, number)
 *   sit on the right of the label; wide controls pass `stack` and go below it.
 * - `ListRow`      — one item in a managed list (launchers, providers, …).
 *
 * Every control applies immediately (no save button): control → the
 * `settings.update` instruction → main validates/persists/broadcasts →
 * settings-store re-renders. Validation failures land in the dialog's error
 * strip and the control snaps back on the next broadcast.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DeepPartial, Settings } from '@shared/types';
import { pipeline } from '@renderer/cpu';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Input } from '@renderer/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip';
import { cn } from '@renderer/lib/utils';
import { translate } from '@renderer/i18n';

export type SetError = (message: string | null) => void;

/** All controls funnel updates through here: instruction in, broadcast out. */
export async function updateSettings(
  partial: DeepPartial<Settings>,
  setError: SetError,
): Promise<void> {
  setError(null);
  try {
    await pipeline.dispatch('settings.update', partial);
  } catch (err) {
    setError(settingsErrorText(err));
  }
}

/** Main's validation failures carry internal field names and ranges
 *  ("[SettingsManager] InvalidSettings: …"); show a plain sentence instead.
 *  The control snaps back to the stored value on the next broadcast. */
function settingsErrorText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return /\[SettingsManager\] InvalidSettings\b/.test(message)
    ? translate('settings.invalidSettingValue')
    : message;
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ──────────────────────────────────────────────────────────────────
// Layout
// ──────────────────────────────────────────────────────────────────

export function PanelHeader({
  heading,
  description,
  actions,
}: {
  heading: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}): JSX.Element {
  return (
    <div className="mb-7 flex items-start gap-4">
      <div className="min-w-0 flex-1">
        <h2 className="text-lg font-semibold tracking-tight text-foreground">{heading}</h2>
        {description && (
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{description}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

export function SettingGroup({
  title,
  description,
  action,
  children,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <section className={cn('mb-8 last:mb-0', className)}>
      {(title || action) && (
        <div className="mb-2 flex items-end gap-3 px-1">
          <div className="min-w-0 flex-1">
            {title && <h3 className="text-[13px] font-semibold text-foreground">{title}</h3>}
            {description && (
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
            )}
          </div>
          {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
        </div>
      )}
      <div className="divide-y divide-subtle overflow-visible rounded-lg border border-subtle bg-card">
        {children}
      </div>
    </section>
  );
}

/**
 * One setting = one row. Compact controls align right of the label; `stack`
 * puts a wide control (text field, picker grid) under the label instead.
 */
export function SettingRow({
  label,
  hint,
  children,
  stack = false,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  stack?: boolean;
}): JSX.Element {
  const text = (
    <div className="min-w-0">
      <div className="select-none text-[13px] font-medium leading-snug text-foreground">{label}</div>
      {hint && <div className="mt-0.5 break-words text-xs leading-relaxed text-muted-foreground">{hint}</div>}
    </div>
  );
  if (stack) {
    return (
      <div className="px-4 py-3.5">
        {text}
        <div className="mt-2.5 min-w-0">{children}</div>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-6 px-4 py-3.5">
      <div className="min-w-0 flex-1">{text}</div>
      <div className="flex shrink-0 items-center justify-end">{children}</div>
    </div>
  );
}

/** A managed-list item: leading visual, title/subtitle, trailing actions. */
export function ListRow({
  leading,
  heading,
  subtitle,
  trailing,
  children,
  onClick,
}: {
  leading?: ReactNode;
  heading: ReactNode;
  subtitle?: ReactNode;
  trailing?: ReactNode;
  children?: ReactNode;
  onClick?: () => void;
}): JSX.Element {
  const head = (
    <>
      {leading && <div className="flex shrink-0 items-center">{leading}</div>}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium text-foreground">{heading}</div>
        {subtitle && <div className="mt-0.5 truncate text-xs text-muted-foreground">{subtitle}</div>}
      </div>
    </>
  );
  return (
    <div className="px-4 py-3">
      <div className="flex items-center gap-3">
        {onClick ? (
          <button
            type="button"
            onClick={onClick}
            className="-mx-2 -my-1.5 flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted"
          >
            {head}
          </button>
        ) : (
          head
        )}
        {trailing && <div className="flex shrink-0 items-center gap-0.5">{trailing}</div>}
      </div>
      {children && <div className="mt-3">{children}</div>}
    </div>
  );
}

export function EmptyRow({ children }: { children: ReactNode }): JSX.Element {
  return <div className="px-4 py-5 text-center text-[13px] text-muted-foreground">{children}</div>;
}

export function Placeholder({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="rounded-lg border border-dashed border-subtle px-4 py-10 text-center text-[13px] text-muted-foreground">
      {children}
    </div>
  );
}

const NOTICE_TONE = {
  error: 'border-destructive/30 bg-destructive/10 text-destructive',
  warning: 'border-rp-gold/30 bg-rp-gold/10 text-foreground',
  info: 'border-rp-iris/30 bg-rp-iris/10 text-foreground',
} as const;

export function Notice({
  tone,
  heading,
  children,
  action,
  className,
}: {
  tone: keyof typeof NOTICE_TONE;
  heading?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn('mb-6 flex items-start gap-3 rounded-lg border px-4 py-3 text-[13px]', NOTICE_TONE[tone], className)}
    >
      <div className="min-w-0 flex-1 whitespace-pre-line break-words">
        {heading && <div className="font-medium">{heading}</div>}
        {children && <div className={cn(heading && 'mt-1 text-xs text-muted-foreground')}>{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/** Small status label; colour classes come from the caller's state table. */
export function StatusPill({ className, children }: { className: string; children: ReactNode }): JSX.Element {
  return (
    <span className={cn('inline-flex shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium', className)}>
      {children}
    </span>
  );
}

/** Ghost icon button used for row actions (move, copy, delete, …). */
export function RowAction({
  label,
  onClick,
  disabled,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: ReactNode;
}): JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          className={cn(
            'inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-30 [&_svg]:h-4 [&_svg]:w-4',
            danger ? 'hover:text-destructive' : 'hover:text-foreground',
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Labelled field for multi-field editors (detail pages, add forms). */
export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <label className={cn('block min-w-0', className)}>
      <span className="mb-1.5 block text-xs font-medium text-muted-foreground">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] leading-relaxed text-muted-foreground">{hint}</span>}
    </label>
  );
}

// ──────────────────────────────────────────────────────────────────
// Controls
// ──────────────────────────────────────────────────────────────────

/**
 * Text input that commits on blur / Enter. Local draft while focused so a
 * settings broadcast mid-typing can't clobber the user's input; the broadcast
 * value re-syncs once the field loses focus. Esc reverts the draft.
 */
export function CommitInput({
  value,
  placeholder,
  onCommit,
  className,
  ariaLabel,
  mono = false,
}: {
  value: string;
  placeholder?: string;
  onCommit: (v: string) => void;
  className?: string;
  ariaLabel?: string;
  mono?: boolean;
}): JSX.Element {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const reverting = useRef(false);

  useEffect(() => {
    if (!focused) setDraft(value);
  }, [value, focused]);

  return (
    <Input
      value={draft}
      placeholder={placeholder}
      aria-label={ariaLabel}
      spellCheck={false}
      className={cn(mono && 'font-mono text-xs', className)}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        if (reverting.current) {
          reverting.current = false;
          setDraft(value);
          return;
        }
        if (draft !== value) onCommit(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          // Esc reverts: the blur below must not commit the draft.
          reverting.current = true;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

/** Two-state switch; commits immediately like every other control. */
export function ToggleSwitch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: string;
  disabled?: boolean;
}): JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-5 w-9 shrink-0 rounded-full p-0.5 transition-colors',
        checked ? 'bg-primary' : 'bg-input',
        disabled && 'cursor-not-allowed opacity-50',
      )}
    >
      <span
        className={cn(
          'block h-4 w-4 rounded-full bg-background shadow-sm transition-transform',
          checked && 'translate-x-4',
        )}
      />
    </button>
  );
}

/**
 * Compact right-hand controls share one box: same height, same corner radius,
 * same border, so a column of rows lines up. Dropdowns and number fields also
 * share one width; segmented controls size to their labels.
 */
const CONTROL_BOX = 'h-7 rounded-md border border-input text-[12px]';
const CONTROL_WIDTH = 'w-36';
/** Apple-style focus: accent border plus a soft halo outside the field. */
const CONTROL_FOCUS = 'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30';

/** Options at or above this count render as a dropdown instead of segments. */
const SEGMENTED_MAX = 3;

/**
 * Enum picker with immediate commit. Up to three options render as a
 * segmented control; four or more fall back to `SelectMenu`.
 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ value: T; label: string; hint?: string }>;
  onChange: (v: T) => void;
}): JSX.Element {
  if (options.length > SEGMENTED_MAX) {
    return <SelectMenu value={value} options={options} onChange={onChange} />;
  }
  return (
    // Classic segmented control: one outlined bar, hairline dividers between
    // segments, the selected segment filled edge to edge (no inner pill).
    <div
      role="radiogroup"
      className={cn(CONTROL_BOX, 'inline-flex items-stretch divide-x divide-input overflow-hidden bg-muted/60')}
    >
      {options.map((o) => {
        const selected = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-label={o.hint}
            aria-checked={selected}
            onClick={() => onChange(o.value)}
            className={cn(
              'whitespace-nowrap px-3 outline-none transition-colors focus-visible:relative focus-visible:z-10 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring',
              selected
                ? 'bg-background font-medium text-foreground'
                : 'text-muted-foreground hover:bg-background/50 hover:text-foreground',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Dropdown enum picker for longer option lists; immediate commit. */
export function SelectMenu<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className,
}: {
  value: T;
  options: Array<{ value: T; label: string; hint?: string }>;
  onChange: (v: T) => void;
  ariaLabel?: string;
  className?: string;
}): JSX.Element {
  const current = options.find((o) => o.value === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          className={cn(
            CONTROL_BOX,
            CONTROL_WIDTH,
            CONTROL_FOCUS,
            'inline-flex items-center justify-between gap-2 bg-background pl-2.5 pr-2 text-foreground outline-none transition-colors hover:bg-muted/40 data-[state=open]:border-ring data-[state=open]:ring-[3px] data-[state=open]:ring-ring/30',
            className,
          )}
        >
          <span className="truncate">{current?.label ?? value}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[var(--radix-dropdown-menu-trigger-width)]">
        {options.map((o) => (
          <DropdownMenuItem
            key={o.value}
            aria-label={o.hint}
            onSelect={() => {
              if (o.value !== value) onChange(o.value);
            }}
            className="text-[12px]"
          >
            <span className="flex-1">{o.label}</span>
            <Check className={cn('h-3.5 w-3.5 text-primary', o.value !== value && 'invisible')} />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Decimal places in `step`, so stepping 0.05 never yields 1.1500000000000001. */
function stepPrecision(step: number): number {
  const text = String(step);
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : text.length - dot - 1;
}

/**
 * Number field with its own stepper buttons (the native spinner is hidden).
 * Commits on blur / Enter / step; out-of-range entries are clamped before they
 * reach main's validator. Esc reverts the draft.
 */
export function NumberCommitInput({
  value,
  min,
  max,
  step,
  unit,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onCommit: (v: number) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(String(value));
  const [focused, setFocused] = useState(false);
  const precision = stepPrecision(step);

  useEffect(() => {
    if (!focused) setDraft(String(value));
  }, [value, focused]);

  const clamp = (n: number): number => Math.min(max, Math.max(min, Number(n.toFixed(precision))));
  const commit = (n: number): void => {
    const v = clamp(n);
    setDraft(String(v));
    if (v !== value) onCommit(v);
  };
  const commitDraft = (): void => {
    const parsed = Number.parseFloat(draft);
    if (Number.isFinite(parsed)) commit(parsed);
    else setDraft(String(value));
  };
  const nudge = (dir: 1 | -1): void => {
    const parsed = Number.parseFloat(draft);
    commit((Number.isFinite(parsed) ? parsed : value) + dir * step);
  };

  const stepButton = (dir: 1 | -1): JSX.Element => {
    const disabled = dir > 0 ? value >= max : value <= min;
    const Icon = dir > 0 ? ChevronUp : ChevronDown;
    return (
      <button
        type="button"
        tabIndex={-1}
        aria-label={t(dir > 0 ? 'settings.increase' : 'settings.decrease')}
        disabled={disabled}
        // Keep focus in the field so a step mid-edit doesn't trigger a blur commit first.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => nudge(dir)}
        className="flex flex-1 items-center justify-center text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
      >
        <Icon className="h-3 w-3" />
      </button>
    );
  };

  return (
    <div
      className={cn(
        CONTROL_BOX,
        CONTROL_WIDTH,
        'group inline-flex items-stretch overflow-hidden bg-background transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30',
      )}
    >
      <input
        type="text"
        inputMode="decimal"
        value={draft}
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent pl-2.5 pr-1 text-right tabular-nums text-foreground outline-none"
        onChange={(e) => setDraft(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          commitDraft();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'ArrowUp') {
            e.preventDefault();
            nudge(1);
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            nudge(-1);
          } else if (e.key === 'Escape') {
            const field = e.currentTarget;
            setDraft(String(value));
            // Blur after the revert renders, so the blur commit is a no-op.
            requestAnimationFrame(() => field.blur());
          }
        }}
      />
      {/* Unit sits inside the box so every control shares the same right edge. */}
      {unit && <span className="flex items-center pr-2 text-muted-foreground">{unit}</span>}
      <div className="flex w-5 flex-col border-l border-input opacity-60 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        {stepButton(1)}
        <div className="h-px bg-input" />
        {stepButton(-1)}
      </div>
    </div>
  );
}

/** Native select styled like Input. */
export function Select({
  value,
  onChange,
  disabled,
  ariaLabel,
  className,
  children,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <select
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={(event) => onChange(event.target.value)}
      className={cn(
        'h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-1 focus:ring-ring disabled:opacity-50',
        className,
      )}
    >
      {children}
    </select>
  );
}
