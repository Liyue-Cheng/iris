import type { KeyboardEvent, ReactNode } from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import { cn } from '@renderer/lib/utils';

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
  detail?: string;
  disabled?: boolean;
}

interface SelectGroup<T extends string> {
  label: string;
  icon?: ReactNode;
  options: readonly SelectOption<T>[];
}

export type SelectProps<T extends string> = {
  value: T | '';
  onChange: (value: T) => void;
  onPreview?: (value: T | null) => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  labelledBy?: string | undefined;
  className?: string;
} & (
  | { options: readonly SelectOption<T>[]; groups?: never }
  | { groups: readonly SelectGroup<T>[]; options?: never }
);

/** Move to the corresponding row of the adjacent group, including uneven lists. */
function moveBetweenGroups(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  const group = event.currentTarget;
  const adjacent = event.key === 'ArrowLeft' ? group.previousElementSibling : group.nextElementSibling;
  if (!adjacent) return;
  const selector = '[role="option"]:not([aria-disabled="true"])';
  const index = Array.from(group.querySelectorAll(selector)).findIndex((item) => item === event.target);
  const options = adjacent.querySelectorAll<HTMLElement>(selector);
  const next = options[Math.min(index, options.length - 1)];
  if (next) {
    event.preventDefault();
    next.focus();
  }
}

function OptionLabel({ option }: { option: SelectOption<string> }): JSX.Element {
  return (
    <>
      {option.icon && <span aria-hidden className="shrink-0 text-foreground/70">{option.icon}</span>}
      <span className="truncate">{option.label}</span>
      {option.detail && <span className="shrink-0 text-[11px] font-normal text-foreground/70">{option.detail}</span>}
    </>
  );
}

/** Single-value picker. An empty value keeps a preset trigger reusable. */
export function Select<T extends string>({
  value, options, groups, onChange, onPreview, placeholder, disabled, ariaLabel, labelledBy, className,
}: SelectProps<T>): JSX.Element {
  const items = options ?? groups.flatMap((group) => group.options);
  const current = items.find((option) => option.value === value);
  const renderOption = (option: SelectOption<T>): JSX.Element => (
    <SelectPrimitive.Item
      key={option.value}
      value={option.value}
      textValue={option.label}
      disabled={option.disabled ?? false}
      aria-selected={option.value === value}
      onFocus={() => onPreview?.(option.value)}
      className={cn(
        'relative flex min-h-8 cursor-default select-none items-center rounded-md py-1.5 pl-2 pr-8 text-[13px] leading-5 outline-none [&>span:first-child]:min-w-0',
        groups && '[@media(max-height:620px)]:min-h-7 [@media(max-height:620px)]:py-1',
        'data-[highlighted]:bg-foreground/[0.07] data-[state=checked]:font-medium data-[state=checked]:data-[highlighted]:bg-primary/[0.12] data-[disabled]:opacity-50',
      )}
    >
      <SelectPrimitive.ItemText>
        <span className="flex min-w-0 items-center gap-2">
          <OptionLabel option={option} />
        </span>
      </SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator className="absolute right-1.5 text-primary">
        <Check aria-hidden className="size-3.5" strokeWidth={2.5} />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
  return (
    <SelectPrimitive.Root
      value={value}
      disabled={disabled || !items.length}
      onOpenChange={(open) => { if (!open) onPreview?.(null); }}
      onValueChange={(next) => {
        const option = items.find((item) => item.value === next);
        if (!disabled && option && !option.disabled && option.value !== value) onChange(option.value);
      }}
    >
      <SelectPrimitive.Trigger
        aria-label={ariaLabel}
        aria-labelledby={labelledBy}
        onKeyDown={(event) => {
          // Closed typeahead would apply a setting immediately (and can reset
          // credentials). Only search the open list, where Enter confirms it.
          if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault();
          }
        }}
        className={cn(
          'inline-flex h-9 w-full min-w-0 items-center gap-2 rounded-[7px] border border-foreground/20 bg-background pl-3 pr-2.5 text-left text-[13px] text-foreground outline-none transition-[border-color,box-shadow,background-color]',
          'enabled:hover:border-foreground/30 enabled:hover:bg-muted/30 disabled:cursor-not-allowed disabled:opacity-50',
          'focus-visible:ring-[3px] focus-visible:ring-ring/20 focus-visible:!border-ring data-[state=open]:!border-ring data-[state=open]:ring-[3px] data-[state=open]:ring-ring/20',
          className,
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2 truncate">
          {current ? <OptionLabel option={current} /> : placeholder}
        </span>
        <SelectPrimitive.Icon asChild>
          <ChevronDown className="size-3.5 shrink-0 text-foreground/70" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          align="end"
          sideOffset={5}
          collisionPadding={10}
          aria-label={ariaLabel}
          aria-labelledby={labelledBy}
          className={cn(
            'z-50 max-h-[min(20rem,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] max-w-[var(--radix-select-content-available-width)] overflow-hidden rounded-[10px] border border-foreground/15 bg-background text-foreground shadow-[0_3px_6px_#00000008,0_10px_28px_#0000001f]',
            'origin-[var(--radix-select-content-transform-origin)] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-[0.98] motion-safe:duration-100',
            groups && 'w-56 min-[480px]:w-[28rem]',
          )}
        >
          <SelectPrimitive.ScrollUpButton className="flex h-5 items-center justify-center">
            <ChevronUp className="size-3.5" />
          </SelectPrimitive.ScrollUpButton>
          <SelectPrimitive.Viewport className={groups ? 'py-1.5 [@media(max-height:620px)]:py-1' : 'p-1'}>
            {groups ? (
              <div className="grid divide-foreground/10 min-[480px]:grid-cols-2 min-[480px]:divide-x">
                {groups.map((group) => (
                  <SelectPrimitive.Group
                    key={group.label}
                    className="min-w-0 px-1.5"
                    onKeyDown={moveBetweenGroups}
                  >
                    <SelectPrimitive.Label className="flex h-8 items-center gap-1.5 px-2 text-xs font-medium text-foreground/70 [@media(max-height:620px)]:h-7">
                      {group.icon}
                      {group.label}
                    </SelectPrimitive.Label>
                    {group.options.map(renderOption)}
                  </SelectPrimitive.Group>
                ))}
              </div>
            ) : options.map(renderOption)}
          </SelectPrimitive.Viewport>
          <SelectPrimitive.ScrollDownButton className="flex h-5 items-center justify-center">
            <ChevronDown className="size-3.5" />
          </SelectPrimitive.ScrollDownButton>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
