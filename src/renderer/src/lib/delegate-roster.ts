import { useSyncExternalStore } from 'react'
import { ipcClient } from '@renderer/lib/ipc-client'

/**
 * 全局子代理花名册的唯一订阅源。
 *
 * 历史问题：状态栏花名册、每个会话行的子代理条、注意力轮询各自挂一个定时器，
 * N 个消费方 = N 路重复 IPC。这个模块把轮询收敛成一份：第一个订阅者挂载时
 * 开始轮询，最后一个卸载时停止，期间所有消费方共享同一份快照。
 */

export type RosterEntry = {
  runId: string
  agent: string
  task: string
  state: string
  startedAt?: number
  durationMs?: number
  ownerSessionFile: string | null
  sessionFile: string | null
  activity?: { tool: string; at: number }
  /** 任务正文归档（主进程按内容哈希落盘）：sha8 = 正文 id，replayed = 同一份正文被再次派发 */
  taskArchive?: { sha8: string; replayed: boolean }
}

const POLL_INTERVAL_MS = 12_000
const EMPTY: RosterEntry[] = []

let snapshot: RosterEntry[] = EMPTY
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | null = null
let inflight: Promise<void> | null = null

async function refresh(): Promise<void> {
  if (inflight) return inflight
  inflight = (async () => {
    try {
      const res = await ipcClient.invoke('delegate.roster', {}).catch(() => null)
      const rawEntries = (res?.entries as RosterEntry[] | undefined) ?? EMPTY
      const archives = (res?.archives ?? {}) as Record<string, { sha8?: string; replayed?: boolean } | undefined>
      // 归档信息合并进条目，消费方不用再单独拉一次
      const next = rawEntries.map((entry) => {
        const archived = archives[entry.runId]
        if (!archived || typeof archived.sha8 !== 'string') return entry
        return { ...entry, taskArchive: { sha8: archived.sha8, replayed: archived.replayed === true } }
      })
      if (JSON.stringify(snapshot) !== JSON.stringify(next)) {
        snapshot = next
        for (const listener of listeners) listener()
      }
    } finally {
      inflight = null
    }
  })()
  return inflight
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!timer) {
    void refresh()
    timer = setInterval(() => void refresh(), POLL_INTERVAL_MS)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && timer) {
      clearInterval(timer)
      timer = null
    }
  }
}

function getSnapshot(): RosterEntry[] {
  return snapshot
}

/** 共享花名册快照：第一个订阅者启动轮询，最后一个卸载时停止。 */
export function useSharedDelegateRoster(): RosterEntry[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** 测试与一次性读取用：立即刷新并返回当前快照。 */
export function refreshDelegateRosterNow(): Promise<void> {
  return refresh()
}

/** 测试专用：清空快照与订阅，避免模块级单例在测试间串场。 */
export function resetDelegateRosterForTest(): void {
  snapshot = EMPTY
  listeners.clear()
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}
