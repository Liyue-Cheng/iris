/**
 * Shared building blocks for the settings dialog.
 *
 * One visual language for every panel:
 * - `PanelHeader`  — page title + one-line description.
 * - `SettingGroup` — optional section title, then ONE bordered card whose
 *   children are separated by hairlines. Cards never nest.
 * - `SettingRow`   — one setting. Compact controls (switch, segmented, number)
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
import { Input } from '@renderer/components/ui/input';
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

/** Small enum picker — one button per option, immediate commit. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ value: T; label: string; hint?: string }>;
  onChange: (v: T) => void;
}): JSX.Element {
  return (
    <div className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-subtle bg-muted/40 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-label={o.hint}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'h-7 whitespace-nowrap rounded-md px-3 text-[12px] transition-colors',
            value === o.value
              ? 'bg-background font-medium text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** CommitInput for numbers; out-of-range values are rejected by main and snap back. */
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
  return (
    <div className="inline-flex items-center gap-2">
      <Input
        type="number"
        className="h-8 w-24 text-right tabular-nums"
        defaultValue={value}
        key={value} // snap back to broadcast value after a rejected commit
        min={min}
        max={max}
        step={step}
        onBlur={(e) => {
          const parsed = Number.parseFloat(e.target.value);
          // Clamp here so an out-of-range entry never reaches main's validator.
          const v = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : value;
          e.target.value = String(v);
          if (v !== value) onCommit(v);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            // Revert before blurring so onBlur sees the original value.
            e.currentTarget.value = String(value);
            e.currentTarget.blur();
          }
        }}
      />
      {unit && <span className="w-6 text-xs text-muted-foreground">{unit}</span>}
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
