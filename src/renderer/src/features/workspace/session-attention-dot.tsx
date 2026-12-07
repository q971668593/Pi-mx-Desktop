import { cn } from '@renderer/lib/utils'
import type { SessionAttention } from '@renderer/lib/session-attention'

export function SessionAttentionDot({
  attention,
  title,
  className,
  count,
}: {
  attention: SessionAttention
  title?: string
  className?: string
  /** 等待中的子代理个数（仅 attention === 'waiting' 时有意义）。 */
  count?: number
}) {
  if (attention === 'idle') return null
  return (
    <span
      className={cn('session-attention-dot', `session-attention-dot--${attention}`, className)}
      title={title}
      aria-hidden
    >
      {attention === 'needs-you' ? '?' : null}
      {attention === 'waiting' && (count ?? 0) > 1 ? (
        <span className="session-attention-count">{count}</span>
      ) : null}
    </span>
  )
}
