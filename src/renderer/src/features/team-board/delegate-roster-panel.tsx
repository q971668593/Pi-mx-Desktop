import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSharedDelegateRoster, type RosterEntry } from '@renderer/lib/delegate-roster'
import { useUIStore } from '@renderer/stores/ui-store'
import { usePaneSessionIdentity } from '@renderer/stores/pane-session-context'

export type { RosterEntry }
import { openDelegateSessionPreview } from '@renderer/lib/delegate-session-navigation'
import { sessionFilesEqual } from '@shared/session-file-key'
import { DelegateAvatar } from './delegate-avatar'
import { cn } from '@renderer/lib/utils'

/**
 * 底部状态栏「子代理」弹层：全部工作区的子代理花名册。
 * 设计语言借鉴 Google 的 Agents 面板：成员花名册（头像+名字+状态点）、
 * 计数徽章、Show/Hide 管理——但骨架用我们自己的 workbench 控件。
 */

const HIDDEN_KEY = 'pi-desktop:delegate-hidden:v1'
const SEEN_KEY = 'pi-desktop:delegate-seen:v1'
const SCOPE_KEY = 'pi-desktop:delegate-scope:v1'
const STORE_CAP = 300

type RosterScope = 'current' | 'all'

function readScope(): RosterScope {
  try {
    return localStorage.getItem(SCOPE_KEY) === 'all' ? 'all' : 'current'
  } catch {
    return 'current'
  }
}

/** 当前对话归属判定：owner 对得上算当前；还没归属但在跑的（刚派出去、索引还没落盘）也先算进当前，不丢。 */
function belongsToCurrent(entry: RosterEntry, currentFile: string | null): boolean {
  if (!currentFile) return true
  if (entry.ownerSessionFile && sessionFilesEqual(entry.ownerSessionFile, currentFile)) return true
  if (!entry.ownerSessionFile && entry.state === 'running') return true
  return false
}

function readIdSet(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return new Set()
    const arr = JSON.parse(raw)
    return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

function writeIdSet(key: string, ids: Set<string>) {
  try {
    localStorage.setItem(key, JSON.stringify([...ids].slice(-STORE_CAP)))
  } catch {
    /* 存储满了也不影响功能 */
  }
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h${minutes % 60}m`
  if (minutes > 0) return `${minutes}m${seconds}s`
  return `${seconds}s`
}

/** 成员名：agent 角色 + runId 尾缀，稳定可辨认（researcher·xq2j）。 */
function memberName(entry: RosterEntry): string {
  const suffix = entry.runId.replace(/^del_/, '').split('_').pop() ?? entry.runId
  return `${entry.agent}·${suffix}`
}

function stateDotClass(state: string): string {
  switch (state) {
    case 'running':
      return 'bg-emerald-500'
    case 'completed':
      return 'bg-zinc-400 dark:bg-zinc-500'
    case 'failed':
    case 'stale':
      return 'bg-red-500'
    default:
      return 'bg-amber-500'
  }
}

/** 状态栏按钮用的轻量计数——与花名册面板共享同一份订阅，不再单独轮询。
 * 按当前对话口径计数：在哪个对话里，就只数那个对话的子代理；没有打开对话时回落到全局。 */
export function useDelegateRosterCounts(): { running: number; unseen: number } {
  const entries = useSharedDelegateRoster()
  const { sessionFile } = usePaneSessionIdentity()
  return useMemo(() => {
    const seen = readIdSet(SEEN_KEY)
    const scoped = sessionFile ? entries.filter((e) => belongsToCurrent(e, sessionFile)) : entries
    let running = 0
    let unseen = 0
    for (const e of scoped) {
      if (e.state === 'running') running++
      else if (!seen.has(e.runId)) unseen++
    }
    return { running, unseen }
  }, [entries, sessionFile])
}

export function DelegateRosterPanel({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const entries = useSharedDelegateRoster()
  const sessions = useUIStore((s) => s.sessions)
  const { sessionFile: currentFile } = usePaneSessionIdentity()
  const [hidden, setHidden] = useState<Set<string>>(() => readIdSet(HIDDEN_KEY))
  const [opening, setOpening] = useState('')
  const [scope, setScope] = useState<RosterScope>(() => readScope())
  // 30s tick 让在跑的时长数字往前走
  const [, setTick] = useState(0)

  useEffect(() => {
    const timer = setInterval(() => setTick((v) => v + 1), 30_000)
    return () => clearInterval(timer)
  }, [])

  const switchScope = useCallback((next: RosterScope) => {
    setScope(next)
    try {
      localStorage.setItem(SCOPE_KEY, next)
    } catch {
      /* 存储满了也不影响功能 */
    }
  }, [])

  // 口径：默认只看当前对话；在哪个对话里，就只列那个对话派出去的。切到“全部”才看 51 个那种全局名单。
  // 没有打开对话时（欢迎页）没有“当前”可言，直接回落到全部。
  const scoped = useMemo(
    () => (scope === 'all' || !currentFile ? entries : entries.filter((e) => belongsToCurrent(e, currentFile))),
    [entries, scope, currentFile],
  )

  // 已经完成的直接隐藏：新出现的已结束成员自动归入 hidden，不打扰列表。
  // 只对“新出现”的生效——用户点了「全部显示」后，旧数据保持可见，不会被立刻藏回去。
  const prevIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const prevIds = prevIdsRef.current
    const newlyFinished = scoped.filter((e) => e.state !== 'running' && !prevIds.has(e.runId))
    const nextPrev = new Set(prevIds)
    for (const e of scoped) nextPrev.add(e.runId)
    prevIdsRef.current = nextPrev
    if (!newlyFinished.length) return
    setHidden((prev) => {
      const next = new Set(prev)
      let changed = false
      for (const e of newlyFinished) {
        if (!next.has(e.runId)) {
          next.add(e.runId)
          changed = true
        }
      }
      if (!changed) return prev
      writeIdSet(HIDDEN_KEY, next)
      return next
    })
  }, [scoped])

  // 打开面板即视为"看过"当前口径下所有已结束的——紫色 new 徽章清掉。
  // 注意只标当前口径：看 A 对话时，不该把 B 对话的新成员也标成已读。
  useEffect(() => {
    const seen = readIdSet(SEEN_KEY)
    let changed = false
    for (const e of scoped) {
      if (e.state !== 'running' && !seen.has(e.runId)) {
        seen.add(e.runId)
        changed = true
      }
    }
    if (changed) writeIdSet(SEEN_KEY, seen)
  }, [scoped])

  const ownerTitle = useCallback(
    (ownerSessionFile: string | null): string => {
      if (!ownerSessionFile) return t('team:roster.ownerUnknown')
      const match = sessions.find((s) => sessionFilesEqual(s.sessionFile, ownerSessionFile))
      return match?.title || match?.firstMessage || t('common:split.untitled')
    },
    [sessions, t],
  )

  const visible = scoped.filter((e) => !hidden.has(e.runId))
  const hiddenEntries = scoped.filter((e) => hidden.has(e.runId))
  // 数量口径：running 看全局 scoped（在跑的藏不掉，两者一致），total 用 scoped 总数——
  // 60 个全完成自动隐藏时显示“共 60 个”而不是“共 0 个”。
  const runningCount = scoped.filter((e) => e.state === 'running').length
  const showScopeToggle = Boolean(currentFile) && entries.length > 0

  const setRunHidden = useCallback((runId: string, hide: boolean) => {
    setHidden((prev) => {
      const next = new Set(prev)
      if (hide) next.add(runId)
      else next.delete(runId)
      writeIdSet(HIDDEN_KEY, next)
      return next
    })
  }, [])

  const openPreview = useCallback(
    async (entry: RosterEntry) => {
      if (!entry.sessionFile || opening) return
      setOpening(entry.runId)
      try {
        await openDelegateSessionPreview({
          key: entry.runId,
          runId: entry.runId,
          agent: entry.agent,
          task: entry.task,
          state: entry.state === 'running' ? 'running' : entry.state === 'completed' ? 'completed' : 'failed',
        } as never)
        onClose()
      } finally {
        setOpening('')
      }
    },
    [opening, onClose],
  )

  if (!entries.length) {
    return (
      <div className="workbench-empty">
        <p>{t('team:roster.empty')}</p>
        <span>{t('team:roster.emptyHint')}</span>
      </div>
    )
  }

  // 当前对话一条都没有，但全局有：说明这个对话没派过子代理，给一句明白话 + 一键去看全部。
  if (!scoped.length) {
    return (
      <div className="flex flex-col">
        {showScopeToggle && (
          <div className="flex items-center gap-1 px-4 pb-2 text-xs">
            <button
              type="button"
              className="rounded-full bg-primary/10 px-2.5 py-1 font-medium text-primary"
              onClick={() => switchScope('current')}
            >
              {t('team:roster.scopeCurrent')}
            </button>
            <button type="button" className="rounded-full px-2.5 py-1 text-foreground-secondary hover:underline" onClick={() => switchScope('all')}>
              {t('team:roster.scopeAll', { total: entries.length })}
            </button>
          </div>
        )}
        <div className="workbench-empty">
          <p>{t('team:roster.emptyCurrent')}</p>
          <span>{t('team:roster.emptyCurrentHint', { total: entries.length })}</span>
          <button type="button" className="workbench-button mt-2" onClick={() => switchScope('all')}>
            {t('team:roster.scopeAll', { total: entries.length })}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col">
      {showScopeToggle && (
        <div className="flex items-center gap-1 px-4 pb-1 text-xs">
          <button
            type="button"
            className={scope === 'current' ? 'rounded-full bg-primary/10 px-2.5 py-1 font-medium text-primary' : 'rounded-full px-2.5 py-1 text-foreground-secondary hover:underline'}
            onClick={() => switchScope('current')}
          >
            {t('team:roster.scopeCurrent')}
          </button>
          <button
            type="button"
            className={scope === 'all' ? 'rounded-full bg-primary/10 px-2.5 py-1 font-medium text-primary' : 'rounded-full px-2.5 py-1 text-foreground-secondary hover:underline'}
            onClick={() => switchScope('all')}
          >
            {t('team:roster.scopeAll', { total: entries.length })}
          </button>
        </div>
      )}
      <div className="flex items-center gap-2 px-4 pb-2 text-xs text-foreground-secondary">
        <span>
          {runningCount > 0
            ? t('team:roster.summaryRunning', { running: runningCount, total: scoped.length })
            : t('team:roster.summary', { total: scoped.length })}
        </span>
        <span className="flex-1" />
        {hiddenEntries.length > 0 && (
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={() => {
              setHidden(() => {
                const next = new Set<string>()
                writeIdSet(HIDDEN_KEY, next)
                return next
              })
            }}
          >
            {t('team:roster.showAll')}
          </button>
        )}
        {visible.length > 1 && (
          <button
            type="button"
            className="hover:underline"
            onClick={() => {
              // 只隐藏已结束的——在跑的不能藏，那是实况。
              const finished = visible.filter((e) => e.state !== 'running').map((e) => e.runId)
              if (!finished.length) return
              setHidden((prev) => {
                const next = new Set(prev)
                for (const id of finished) next.add(id)
                writeIdSet(HIDDEN_KEY, next)
                return next
              })
            }}
          >
            {t('team:roster.hideDone')}
          </button>
        )}
      </div>
      <section className="workbench-group" aria-label={t('team:roster.title')}>
        {visible.map((entry) => {
          const running = entry.state === 'running'
          const elapsed = running && entry.startedAt ? Date.now() - entry.startedAt : entry.durationMs
          return (
            <div key={entry.runId} className="workbench-resource-row">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <span className="relative mt-0.5 shrink-0">
                  <DelegateAvatar seed={entry.runId} size={28} />
                  <span
                    className={cn(
                      'absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-raised)]',
                      stateDotClass(entry.state),
                      running && 'animate-pulse',
                    )}
                    aria-hidden
                  />
                </span>
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  disabled={!entry.sessionFile || opening === entry.runId}
                  onClick={() => void openPreview(entry)}
                  title={entry.sessionFile ? t('team:roster.openPreview') : t('team:roster.noSessionFile')}
                >
                  <div className="workbench-row-title flex items-center gap-1.5">
                    <span className="truncate font-medium">{memberName(entry)}</span>
                    <span className={cn('shrink-0 text-[10px]', entry.state === 'failed' || entry.state === 'stale' ? 'text-red-500' : 'text-foreground-secondary')}>
                      {t(`team:roster.state.${entry.state}`, { defaultValue: entry.state })}
                    </span>
                  </div>
                  <div className="workbench-row-detail">
                    {entry.task ? `${entry.task.slice(0, 80)} · ` : ''}
                    {ownerTitle(entry.ownerSessionFile)}
                    {elapsed != null ? ` · ${formatDuration(elapsed)}` : ''}
                    {running && entry.activity ? ` · ${entry.activity.tool}` : ''}
                    {entry.taskArchive ? ` · ${t('team:roster.taskArchive', { id: entry.taskArchive.sha8 })}` : ''}
                    {entry.taskArchive?.replayed ? ` (${t('team:roster.taskReplayed')})` : ''}
                  </div>
                </button>
              </div>
              {!running && (
                <button
                  type="button"
                  className="workbench-button"
                  onClick={() => setRunHidden(entry.runId, true)}
                >
                  {t('team:roster.hide')}
                </button>
              )}
            </div>
          )
        })}
      </section>
      {hiddenEntries.length > 0 && (
        <p className="px-4 pb-3 text-[11px] text-foreground-secondary">
          {t('team:roster.hiddenCount', { count: hiddenEntries.length })}
        </p>
      )}
    </div>
  )
}
