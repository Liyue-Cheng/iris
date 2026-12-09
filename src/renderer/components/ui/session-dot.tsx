/**
 * Session status light — the renderer-wide indicator for a terminal's state:
 *   蓝 工作中 · 金 空闲/需要你 · 红 出错 · 绿对勾 已完成（驻留）.
 * `blocked` and `idle` share the gold dot for now. `exited` and "no session"
 * draw nothing: the indicator marks something to know about, not "a terminal
 * exists". A check rather than a dot for `done` because a finished result
 * lingers and the shape carries it without color.
 */
import type { SessionBadge } from '@renderer/lib/session-projection';
import { cn } from '@renderer/lib/utils';
import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';

const DOT: Record<Exclude<SessionBadge, 'done'>, {
  cls: string;
  labelKey: 'session.working' | 'session.blocked' | 'session.error' | 'session.idle';
}> = {
  working: { cls: 'bg-[var(--rp-foam)]', labelKey: 'session.working' },
  blocked: { cls: 'bg-[var(--rp-gold)]', labelKey: 'session.blocked' },
  idle: { cls: 'bg-[var(--rp-gold)]', labelKey: 'session.idle' },
  error: { cls: 'bg-destructive', labelKey: 'session.error' },
};

export function SessionDot({
  badge,
  className,
}: {
  badge: SessionBadge | null;
  className?: string;
}): JSX.Element {
  const { t } = useTranslation();
  return (
    <span className={cn('flex w-3 shrink-0 items-center justify-center', className)}>
      {badge === 'done' ? (
        <Check
          className="h-3 w-3 shrink-0 text-emerald-500/80"
          role="img"
          aria-label={t('session.done')}
        />
      ) : badge && (
        <span
          className={cn('size-2 rounded-full', DOT[badge].cls)}
          aria-label={t(DOT[badge].labelKey)}
        />
      )}
    </span>
  );
}
