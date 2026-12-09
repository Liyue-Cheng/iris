import * as React from 'react';

import { cn } from '@renderer/lib/utils';

export interface CheckboxProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'checked' | 'onChange'> {
  checked: boolean | 'indeterminate';
  onCheckedChange?: (checked: boolean) => void;
}

/**
 * Rounded-square checkbox modelled on cutie's hand-drawn box: transparent
 * fill, thick border that turns into the primary colour on hover / check, and
 * a check mark drawn with borders instead of an icon glyph.
 *
 * The transparent native input covers the whole box so keyboard focus,
 * form semantics and screen-reader state are preserved; the styled span is
 * purely presentational and follows the input through `peer-*` variants.
 * `indeterminate` is a DOM property, not an attribute, so it is set on the
 * ref; the visible dash is rendered from the same prop.
 */
export function Checkbox({
  className,
  checked,
  onCheckedChange,
  disabled,
  ...props
}: CheckboxProps): JSX.Element {
  const input = React.useRef<HTMLInputElement>(null);
  const mixed = checked === 'indeterminate';

  React.useLayoutEffect(() => {
    if (input.current) input.current.indeterminate = mixed;
  }, [mixed]);

  return (
    <label
      className={cn(
        // Inline flex baselines depend on their children. Keep the painted
        // state out of flow and align the fixed box, not the check's baseline.
        'relative inline-flex size-4 shrink-0 align-middle',
        disabled ? 'cursor-not-allowed' : 'cursor-pointer',
        className,
      )}
    >
      <input
        ref={input}
        type="checkbox"
        className="peer absolute inset-0 m-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
        checked={checked === true}
        disabled={disabled}
        onChange={(event) => {
          // Clicking clears the native mixed state; restore the controlled
          // value even if the parent rejects or delays this change.
          event.currentTarget.indeterminate = mixed;
          onCheckedChange?.(event.currentTarget.checked);
        }}
        {...props}
      />
      <span
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-0 flex items-center justify-center rounded-[4px] border-2 bg-transparent transition-colors duration-100',
          'peer-focus-visible:ring-1 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-background',
          'peer-disabled:opacity-40',
          checked
            ? 'border-primary'
            : 'border-muted-foreground/55 peer-hover:border-primary peer-hover:bg-primary/10',
          mixed && 'bg-primary/10',
        )}
      >
        {checked === true && (
          <span className="absolute block h-[7px] w-[3.5px] -translate-y-px rotate-45 border-b-2 border-r-2 border-primary" />
        )}
        {mixed && <span className="absolute block h-[2px] w-[7px] rounded-full bg-primary" />}
      </span>
    </label>
  );
}
