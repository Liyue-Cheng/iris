import { useEffect, useId, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@renderer/lib/utils';

export interface NumberInputProps {
  value: number;
  min: number;
  max?: number;
  /** Omit for large counts where individual increments are impractical. */
  step?: number;
  integer?: boolean;
  unit?: string;
  disabled?: boolean;
  ariaLabel?: string;
  labelledBy?: string | undefined;
  className?: string;
  onCommit: (value: number) => void;
  onEditStateChange?: (state: 'clean' | 'dirty' | 'invalid') => void;
}

function parseDraft(text: string, integer: boolean, min: number, max?: number): number | null {
  const raw = text.trim();
  const pattern = integer ? /^[+-]?\d+$/ : /^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/;
  if (!pattern.test(raw)) return null;
  const n = Number(raw.replace(',', '.'));
  if (!Number.isFinite(n) || (integer && !Number.isSafeInteger(n))) return null;
  return n >= min && (max === undefined || n <= max) ? n : null;
}

// Remove binary addition noise without quantizing typed values to the step.
function offset(value: number, delta: number, min: number, max = Infinity): number {
  const next = Number((value + delta).toPrecision(15));
  return Math.min(max, Math.max(min, next));
}

type Press = { delta: number; preview: number | null };

/**
 * Keep the editable text separate from the last accepted value. A broadcast
 * should update an idle field but never replace an in-progress edit.
 */
export function NumberInput({
  value, min, max, step, integer = false, unit, disabled = false,
  ariaLabel, labelledBy, className, onCommit, onEditStateChange,
}: NumberInputProps): JSX.Element {
  const { t } = useTranslation();
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [showError, setShowError] = useState(false);
  const [press, setPress] = useState<Press | null>(null);
  const reverting = useRef(false);
  const current = draft === null ? value : parseDraft(draft, integer, min, max);
  const displayed = press?.preview ?? current;
  const stepped = step !== undefined;
  const invalid = current === null;

  // Give the user time to finish typing, especially for multi-digit minima.
  useEffect(() => {
    if (!invalid) return;
    const timer = window.setTimeout(() => setShowError(true), 600);
    return () => window.clearTimeout(timer);
  }, [invalid, draft]);

  // Holding a button previews locally. Apply once on release so a zoom change
  // can't move the target out from under the pointer during the gesture.
  useEffect(() => {
    if (!press || displayed === null || disabled) return;
    const next = offset(displayed, press.delta, min, max);
    if (next === displayed) return;
    const timer = window.setTimeout(() => {
      setPress({ delta: press.delta, preview: next });
    }, press.preview === null ? 420 : 90);
    return () => window.clearTimeout(timer);
  }, [press, displayed, disabled, min, max]);

  const finish = (next: number | null): void => {
    setDraft(null);
    setPress(null);
    setShowError(false);
    onEditStateChange?.('clean');
    if (!disabled && next !== null && next !== value) onCommit(next);
  };

  const nudge = (direction: number): void => {
    if (!stepped || invalid) return;
    finish(press?.preview ?? offset(current, direction * step, min, max));
  };

  const button = (direction: -1 | 1): JSX.Element => {
    const Icon = direction < 0 ? Minus : Plus;
    const atLimit = direction < 0 ? current === min : current === max;
    return (
      <button
        type="button"
        tabIndex={-1}
        aria-label={t(direction < 0 ? 'settings.decrease' : 'settings.increase')}
        aria-controls={id}
        disabled={disabled || invalid || atLimit}
        onPointerDown={(event) => {
          if (event.button === 0 && event.isPrimary && stepped) {
            setPress({ delta: direction * step, preview: null });
          }
        }}
        onPointerLeave={() => setPress(null)}
        onPointerCancel={() => setPress(null)}
        onMouseDown={(event) => {
          // Don't commit the draft before stepping from it.
          if (document.activeElement?.id === id) event.preventDefault();
        }}
        onClick={() => nudge(direction)}
        className="flex w-8 shrink-0 items-center justify-center rounded-[5px] text-foreground/70 transition-colors enabled:hover:bg-foreground/[0.07] enabled:hover:text-foreground enabled:active:bg-foreground/[0.13] disabled:opacity-30"
      >
        <Icon aria-hidden className="size-3.5" strokeWidth={2} />
      </button>
    );
  };

  const input = (
    <input
      id={id}
      type="text"
      inputMode={integer ? 'numeric' : 'decimal'}
      spellCheck={false}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      aria-invalid={invalid}
      aria-describedby={showError ? `${id}-error` : undefined}
      role={stepped ? 'spinbutton' : undefined}
      aria-valuemin={stepped ? min : undefined}
      aria-valuemax={stepped ? max : undefined}
      aria-valuenow={stepped ? displayed ?? value : undefined}
      aria-valuetext={stepped && unit ? `${displayed ?? value} ${unit}` : undefined}
      value={press?.preview ?? draft ?? String(value)}
      className={cn(
        'h-full min-w-0 bg-transparent tabular-nums text-foreground outline-none selection:bg-primary/25 selection:text-foreground',
        stepped ? 'max-w-full text-center font-medium [field-sizing:content]' : 'w-full px-3',
      )}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => {
        const raw = event.target.value.trimEnd();
        const text = unit && raw.endsWith(unit) ? raw.slice(0, -unit.length).trimEnd() : raw;
        const next = parseDraft(text, integer, min, max);
        setDraft(text);
        setShowError(false);
        onEditStateChange?.(next === null ? 'invalid' : next === value ? 'clean' : 'dirty');
      }}
      onBlur={() => {
        finish(reverting.current ? null : current);
        reverting.current = false;
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        const field = event.currentTarget;
        if (event.key === 'Enter') {
          event.preventDefault();
          if (invalid) {
            setShowError(true);
            field.select();
          } else field.blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          reverting.current = true;
          field.blur();
        } else if (stepped && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          if (event.key === 'ArrowUp') nudge(1);
          else if (event.key === 'ArrowDown') nudge(-1);
          else if (event.key === 'Home') finish(min);
          else if (event.key === 'End' && max !== undefined) finish(max);
          else return;
          event.preventDefault();
        }
      }}
    />
  );

  return (
    <div className={cn(
      'relative flex h-9 w-full min-w-0 items-stretch rounded-[7px] border border-foreground/20 bg-background text-[13px] transition-[border-color,box-shadow]',
      'hover:border-foreground/30 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/20 focus-within:hover:border-ring',
      stepped && 'p-0.5',
      disabled && 'pointer-events-none opacity-50',
      className,
      showError && 'focus-within:border-destructive focus-within:ring-destructive/20 focus-within:hover:border-destructive',
      showError && stepped && 'mb-5',
    )}>
      {stepped ? (
        <>
          {button(-1)}
          <label className="flex min-w-0 flex-1 cursor-text items-center justify-center">
            {input}
            {unit && (
              <span aria-hidden className={cn('select-none', unit !== '%' && 'ml-[3px] text-xs text-foreground/70')}>{unit}</span>
            )}
          </label>
          {button(1)}
        </>
      ) : input}
      {showError && (
        <span
          id={`${id}-error`}
          role="alert"
          className={cn('absolute top-full mt-1 w-max text-[11px] font-medium leading-4 text-foreground', stepped ? 'right-0' : 'left-0')}
        >
          {max === undefined
            ? t('settings.numberMinimum', { min })
            : t(integer ? 'settings.numberInteger' : 'settings.numberRange', { min, max, unit: unit ?? '' })}
        </span>
      )}
    </div>
  );
}
