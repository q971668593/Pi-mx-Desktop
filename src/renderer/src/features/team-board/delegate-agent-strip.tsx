import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Bot, ChevronDown, Loader2 } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import { openDelegateSessionPreview } from '@renderer/lib/delegate-session-navigation'
import { usePaneSessionIdentity } from '@renderer/stores/pane-session-context'
import { useSharedDelegateRoster } from '@renderer/lib/delegate-roster'
import { sessionFilesEqual } from '@shared/session-file-key'

/**
 * 右上角「子代理」常驻管理条。
 *
 * 和旧悬浮条的本质区别：旧版只显示「正在跑」的，跑完一条消失一条，全跑完整条消失，
 * 用户事后无法回查。管理条是持久的 —— 只要这个会话派出过子代理（哪怕全部已完成），
 * 条就在，随时可以点开回看谁成功了、谁失败了、报告在哪。
 *
 * 数据源是主进程看门狗：父会话 transcript 里索引的派出/完成记录 + temp 产物实况核对 +
 * `.activity` 尾部解析出的「最近在干嘛」。不依赖时间线行是否被虚拟化加载。
 */

type LaneSnapshot = {
  runId: string
  agent: string
  task: string
  state: string
  startedAt?: number
  updatedAt?: number
  durationMs?: number
  file?: string
  preview?: string
  sessionFile: string | null
  activity?: { tool: string; at: number }
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h${minutes % 60}m`
  if (minutes > 0) return `${minutes}m${seconds}s`
  return `${seconds}s`
}

function laneSortKey(lane: LaneSnapshot): number {
  // 在跑的最前（新的在前），然后失败/中断，最后已完成。每组内按开始时间倒序。
  const group = lane.state === 'running' ? 0 : lane.state === 'completed' ? 2 : 1
  return group
}

export function DelegateAgentStrip() {
  const { t } = useTranslation()
  const { sessionFile } = usePaneSessionIdentity()
  const [lanes, setLanes] = useState<LaneSnapshot[]>([])
  // 默认收起：用户明确要求管理条不自动展开（全局花名册在底部状态栏）。
  const [expanded, setExpanded] = useState(false)
  const [opening, setOpening] = useState('')
  // 30s 一次轻量 tick，只驱动时长数字往前走，不发 IPC。
  const [, setTick] = useState(0)
  const knownRunIds = useRef<Set<string>>(new Set())

  // 历史快照（含已完成的）：换会话时拉一次，之后在花名册快照变化时再补拉——
  // 花名册 12s 一刷且已覆盖在跑的实况，这里不再需要自己的定时器。
  const roster = useSharedDelegateRoster()
  const rosterKey = useMemo(
    () =>
      roster
        .filter((entry) => sessionFile && entry.ownerSessionFile && sessionFilesEqual(entry.ownerSessionFile, sessionFile))
        .map((entry) => `${entry.runId}:${entry.state}`)
        .join('|'),
    [roster, sessionFile],
  )

  useEffect(() => {
    if (!sessionFile) {
      setLanes([])
      return
    }
    let cancelled = false
    const load = async () => {
      try {
        const res = (await ipcClient.invoke('delegate.sessionRuns', { sessionFile })) as {
          runs?: LaneSnapshot[]
        }
        if (!cancelled && res?.runs) setLanes(res.runs)
      } catch {
        /* 主进程还没就绪：花名册下一次变化时再试 */
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [sessionFile, rosterKey])

  useEffect(() => {
    const timer = window.setInterval(() => setTick((v) => v + 1), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  // 换会话：回到收起状态，避免上一会话的兵带过来。
  useEffect(() => {
    setExpanded(false)
    knownRunIds.current = new Set()
  }, [sessionFile])

  // 只维护已知集合（供 pill 的“新出现”语义留余地），不做任何自动展开。
  useEffect(() => {
    knownRunIds.current = new Set(lanes.map((lane) => lane.runId))
  }, [lanes])

  const sorted = useMemo(
    () =>
      [...lanes].sort((a, b) => {
        const group = laneSortKey(a) - laneSortKey(b)
        if (group !== 0) return group
        return (b.startedAt ?? 0) - (a.startedAt ?? 0)
      }),
    [lanes],
  )
  const runningCount = useMemo(() => lanes.filter((lane) => lane.state === 'running').length, [lanes])
  const failedCount = useMemo(
    () => lanes.filter((lane) => lane.state !== 'running' && lane.state !== 'completed').length,
    [lanes],
  )

  const open = useCallback(
    async (lane: LaneSnapshot) => {
      if (opening) return
      setOpening(lane.runId)
      try {
        await openDelegateSessionPreview({
          key: lane.runId,
          runId: lane.runId,
          agent: lane.agent,
          task: lane.task,
          state: lane.state === 'running' ? 'running' : 'completed',
          startedAt: lane.startedAt ?? 0,
          durationMs: lane.durationMs,
          file: lane.file,
          preview: lane.preview,
        })
      } finally {
        setOpening('')
      }
    },
    [opening],
  )

  if (!sessionFile || lanes.length === 0) return null

  return (
    <div className="absolute right-3 top-11 z-20 flex w-full max-w-[340px] flex-col items-end gap-1">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        title={t('team:delegate.hint')}
        className="electron-no-drag inline-flex items-center gap-1.5 rounded-md border border-border/50 bg-[color-mix(in_srgb,var(--surface-sidebar)_92%,transparent)] px-2 py-1 text-2xs text-foreground-tertiary shadow-sm hover:text-foreground"
      >
        {runningCount > 0 ? (
          <Loader2 className="h-3 w-3 animate-spin text-primary" />
        ) : failedCount > 0 ? (
          <AlertTriangle className="h-3 w-3 text-destructive" />
        ) : (
          <Bot className="h-3 w-3" />
        )}
        <span>
          {runningCount > 0
            ? t('team:delegate.running', { count: runningCount })
            : t('team:delegate.idle', { count: lanes.length })}
        </span>
        <ChevronDown className={cn('h-3 w-3 transition-transform', !expanded && '-rotate-90')} />
      </button>
      {expanded ? (
        <div
          data-independent-scroll
          className="flex max-h-72 w-full flex-col gap-0.5 overflow-y-auto rounded-lg border border-border/60 bg-card/95 p-1 shadow-lg"
        >
          {sorted.map((lane) => (
            <DelegateRunRow key={lane.runId} lane={lane} opening={opening === lane.runId} onOpen={() => void open(lane)} />
          ))}
        </div>
      ) : null}
    </div>
  )
}

function DelegateRunRow({
  lane,
  opening,
  onOpen,
}: {
  lane: LaneSnapshot
  opening: boolean
  onOpen: () => void
}) {
  const { t } = useTranslation()
  const live = lane.state === 'running'
  const failed = !live && lane.state !== 'completed'
  const task = lane.task ? lane.task.replace(/\s+/g, ' ').trim() : ''
  const elapsed = live && lane.startedAt ? Date.now() - lane.startedAt : lane.durationMs
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={opening}
      title={task || lane.runId}
      className={cn(
        'flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-2xs text-foreground-secondary',
        'hover:bg-[var(--bg-hover)] hover:text-foreground disabled:opacity-60',
        failed && 'bg-destructive/5',
      )}
    >
      <span
        className={cn(
          'h-1.5 w-1.5 shrink-0 rounded-full',
          live ? 'animate-pulse bg-primary' : failed ? 'bg-destructive' : 'bg-emerald-500',
        )}
      />
      <Bot className="h-3 w-3 shrink-0 opacity-60" />
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 font-medium text-foreground">{lane.agent}</span>
          <span className="min-w-0 flex-1 truncate opacity-80">{task}</span>
        </span>
        {live && lane.activity ? (
          <span className="truncate pl-0 text-[10px] opacity-55">
            {t('team:delegate.activity', { tool: lane.activity.tool })}
          </span>
        ) : null}
      </span>
      {elapsed != null && elapsed > 0 ? (
        <span className="shrink-0 tabular-nums opacity-60">{formatDuration(elapsed)}</span>
      ) : null}
      <span className={cn('shrink-0 opacity-60', failed && 'text-destructive opacity-90')}>
        {live
          ? t('team:delegate.stateRunning')
          : lane.state === 'completed'
            ? t('team:delegate.stateDone')
            : lane.state === 'stale'
              ? t('team:delegate.stateStale')
              : t('team:delegate.stateFailed')}
      </span>
    </button>
  )
}
