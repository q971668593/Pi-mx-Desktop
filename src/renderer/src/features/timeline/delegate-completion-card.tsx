import { memo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, CheckCircle2, ChevronDown, XCircle } from '@renderer/components/icons'
import {
  delegateCompletionUserFacingText,
  parseDelegateCompletion,
} from '@shared/delegate-completion'
import { MessageHoverActions, MessageHoverShell } from './message-hover-actions'

/**
 * 子代理完成通知的紧凑卡片。
 *
 * billion-context 把完成汇报以「纯文本 user 消息」注入主会话（这是它驱动主 AI
 * 继续工作的机制，改不动）。对用户来说它根本不是"用户发的消息"，原样画成右侧
 * 大气泡既误解又占屏。这里识别出来画成一张系统事件卡：一行说清谁、成败、任务，
 * 展开能看到剥离了机器指令的用户可读正文；全文复制/引用/回退等消息操作仍然保留。
 */
export const DelegateCompletionCard = memo(function DelegateCompletionCard({
  text,
  timestamp,
  sessionEntryId,
  showMessageActions,
}: {
  text: string
  timestamp?: number
  sessionEntryId?: string
  showMessageActions?: boolean
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const info = parseDelegateCompletion(text)
  if (!info) return null

  const failed = info.outcome === 'failed'
  const StatusIcon = failed ? XCircle : CheckCircle2
  const tone = failed ? 'text-red-500' : 'text-emerald-600 dark:text-emerald-400'
  const userFacing = expanded ? delegateCompletionUserFacingText(text) : null

  return (
    <div className="timeline-message-row flex justify-center px-4 py-1">
      <MessageHoverShell
        align="right"
        reserve={showMessageActions}
        actions={
          showMessageActions ? (
            <MessageHoverActions
              text={text}
              timestamp={Number(timestamp ?? 0)}
              align="right"
              sessionEntryId={sessionEntryId}
            />
          ) : null
        }
      >
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className={`w-full max-w-[560px] rounded-lg border px-3 py-1.5 text-left transition-colors ${
            failed
              ? 'border-red-500/25 bg-red-500/[0.04] hover:bg-red-500/[0.08]'
              : 'border-border bg-[var(--bg-raised)] hover:bg-[var(--bg-hover)]'
          }`}
          aria-expanded={expanded}
        >
          <div className="flex items-center gap-1.5 text-[11px]">
            <StatusIcon className={`h-3.5 w-3.5 shrink-0 ${tone}`} aria-hidden />
            <Bot className="h-3 w-3 shrink-0 text-foreground-secondary" aria-hidden />
            <span className="font-medium text-foreground">{info.agent}</span>
            <span className={`${tone}`}>
              {failed ? t('team:delegateCompletion.failed') : t('team:delegateCompletion.completed')}
            </span>
            {info.usageSummary && (
              <span className="text-foreground-secondary/70">{info.usageSummary}</span>
            )}
            <span className="flex-1" />
            <ChevronDown
              className={`h-3 w-3 shrink-0 text-foreground-secondary transition-transform ${expanded ? 'rotate-180' : ''}`}
              aria-hidden
            />
          </div>
          {info.taskFirstLine && (
            <div className="mt-0.5 line-clamp-1 text-[11px] text-foreground-secondary">
              {info.taskFirstLine}
            </div>
          )}
          {expanded && (
            <div className="mt-1.5 max-h-64 overflow-y-auto whitespace-pre-wrap break-all rounded border-t border-border/60 pt-1.5 font-mono text-[10.5px] leading-relaxed text-foreground-secondary">
              {userFacing ?? text}
            </div>
          )}
        </button>
      </MessageHoverShell>
    </div>
  )
})

/** user 消息文本是否为子代理完成通知（渲染分支判定用，纯函数）。 */
export function isDelegateCompletionText(text: string): boolean {
  return parseDelegateCompletion(text) !== null
}
