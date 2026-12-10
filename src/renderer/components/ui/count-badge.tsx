/**
 * The small count chip pinned to the top-right corner of an icon button
 * (project toolbar's todo/git buttons, the document header's asset button).
 * One implementation so every corner badge reads the same.
 *
 * The host button must be `relative`. A zero count renders nothing.
 */
import { cn } from '@renderer/lib/utils';

export function CountBadge({
  count,
  className,
}: {
  count: number | null | undefined;
  className?: string;
}): JSX.Element | null {
  if (!count || count <= 0) return null;
  return (
    <span
      className={cn(
        'absolute -right-px -top-px min-w-3 rounded-sm bg-muted px-0.5 text-center text-[9px] leading-3 text-muted-foreground',
        className,
      )}
    >
      {count}
    </span>
  );
}
