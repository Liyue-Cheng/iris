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
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { DeepPartial, Settings } from '@shared/types';
import { pipeline } from '@renderer/cpu';
import { Input } from '@renderer/components/ui/input';
import { NumberInput, type NumberInputProps } from '@renderer/components/ui/number-input';
import { Select, type SelectProps } from '@renderer/components/ui/select';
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
    <div className="mb-5 flex flex-wrap items-start gap-x-4 gap-y-2">
      <div className="min-w-0 flex-1 break-words">
        <h2 className="text-[22px] font-semibold leading-8 tracking-tight text-foreground">{heading}</h2>
        {description && (
          <p className="mt-1.5 text-[13px] leading-relaxed text-foreground/65">{description}</p>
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
    <section className={cn('mb-7 last:mb-0', className)}>
      {(title || action) && (
        <div className="mb-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-52">
            {title && <h3 className="text-sm font-semibold text-foreground">{title}</h3>}
            {description && (
              <p className="mt-1 text-xs leading-relaxed text-foreground/65">{description}</p>
            )}
          </div>
          {action && <div className="ml-auto flex flex-wrap items-center gap-2">{action}</div>}
        </div>
      )}
      <div className="divide-y divide-foreground/[0.08] overflow-visible rounded-xl border border-foreground/[0.12] bg-shell/50">
        {children}
      </div>
    </section>
  );
}

// Associate a compact control with its visible row label, including when
// responsive wrapping puts the control on the next line.
const RowLabelId = createContext<string | undefined>(undefined);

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
  const labelId = useId();
  return (
    <div className={cn('px-[18px]', stack ? 'py-3.5' : 'flex min-h-[54px] flex-wrap items-center gap-x-5 gap-y-2 py-3')}>
      <div className="min-w-0 flex-1 basis-28">
        <div id={labelId} className="select-none text-[13px] font-medium leading-5 text-foreground">{label}</div>
        {hint && <div className="mt-0.5 break-words text-xs leading-[18px] text-foreground/[0.68]">{hint}</div>}
      </div>
      <div className={stack ? 'mt-2.5 min-w-0' : 'ml-auto flex max-w-full items-center justify-end'}>
        <RowLabelId.Provider value={labelId}>{children}</RowLabelId.Provider>
      </div>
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
    <div className="px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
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
        {trailing && <div className="ml-auto flex max-w-full flex-wrap items-center gap-0.5">{trailing}</div>}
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
      <span className="mb-1.5 block text-xs font-medium text-foreground/75">{label}</span>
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
  const labelId = useContext(RowLabelId);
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
      aria-labelledby={ariaLabel ? undefined : labelId}
      spellCheck={false}
      className={cn('border-foreground/20 bg-background text-[13px] shadow-none', CONTROL_FOCUS, mono && 'font-mono text-xs', className)}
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
  const labelId = useContext(RowLabelId);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-labelledby={label ? undefined : labelId}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-5 w-9 shrink-0 rounded-full p-0.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        checked ? 'bg-primary hover:bg-primary/90' : 'bg-foreground/25 hover:bg-foreground/35',
        disabled && 'cursor-not-allowed opacity-50',
      )}
    >
      <span
        className={cn(
          'block h-4 w-4 rounded-full bg-background shadow-[0_1px_3px_#0003] motion-safe:transition-transform',
          checked && 'translate-x-4',
        )}
      />
    </button>
  );
}

/**
 * Compact right-hand controls share one box: same height, same corner radius,
 * same border. A group can set --control-width to align a mix of controls.
 */
const CONTROL_BOX = 'h-[30px] rounded-[7px] border border-foreground/20 text-xs hover:border-foreground/30';
const CONTROL_WIDTH = 'w-[var(--control-width,9rem)]';
/** Apple-style focus: accent border plus a soft halo outside the field. */
const CONTROL_FOCUS = 'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/20';

/** Larger sets render as a dropdown instead of segments. */
const SEGMENTED_MAX = 3;

/**
 * Enum picker with immediate commit. Up to three options render as a
 * segmented control; four or more fall back to `SelectMenu`.
 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  ariaLabel?: string;
  options: Array<{ value: T; label: string; hint?: string }>;
  onChange: (v: T) => void;
}): JSX.Element {
  const labelId = useContext(RowLabelId);
  if (options.length > SEGMENTED_MAX) {
    return <SelectMenu value={value} options={options} onChange={onChange} />;
  }
  return (
    // Classic segmented control: one outlined bar, hairline dividers between
    // segments, the selected segment filled edge to edge (no inner pill).
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabel ? undefined : labelId}
      className={cn(CONTROL_BOX, 'inline-flex w-[var(--control-width,auto)] items-stretch divide-x divide-foreground/15 overflow-hidden bg-muted transition-colors')}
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
              'flex-1 whitespace-nowrap px-2.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
              selected
                ? 'bg-background font-semibold text-foreground'
                : 'text-foreground/70 hover:bg-background/60 hover:text-foreground',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Compact selector aligned with the other controls in a settings row. */
export function SelectMenu<T extends string>(props: SelectProps<T>): JSX.Element {
  const labelId = useContext(RowLabelId);
  return (
    <Select
      {...props}
      labelledBy={props.ariaLabel ? undefined : labelId}
      className={cn(CONTROL_BOX, CONTROL_WIDTH, 'text-[13px]', props.className)}
    />
  );
}

type NumberCommitInputProps = Pick<NumberInputProps, 'value' | 'min' | 'unit' | 'integer'> & {
  step: number;
  max: number;
  patch: (value: number) => DeepPartial<Settings>;
  setError: SetError;
};

export function NumberCommitInput({ value, patch, setError, ...props }: NumberCommitInputProps): JSX.Element {
  const labelId = useContext(RowLabelId);
  // Settings writes are serialized. Rapid steps must start at the most recent
  // request, even while older values are being broadcast back to this window.
  const [pending, setPending] = useState<{ value: number } | null>(null);
  const commit = (next: number): void => {
    const request = { value: next };
    setPending(request);
    void updateSettings(patch(next), setError).finally(() => {
      setPending((latest) => latest === request ? null : latest);
    });
  };
  return (
    <NumberInput
      {...props}
      value={pending?.value ?? value}
      onCommit={commit}
      labelledBy={labelId}
      className={cn(CONTROL_BOX, CONTROL_WIDTH, 'text-[13px]')}
    />
  );
}
