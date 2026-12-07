import { useEffect } from 'react'
import { useUIStore } from '@renderer/stores/ui-store'
import { useSharedDelegateRoster } from '@renderer/lib/delegate-roster'
import { normalizeSessionFileKey } from '@renderer/lib/session-file-key'

/**
 * 侧栏「等待中」状态的数据泵：订阅全局共享花名册（单例轮询，面板/管理条/这里
 * 只点一次菜），把「哪个会话还有几个子代理在跑」折算成计数写进 store，
 * 各会话行的状态点自动重投影。
 *
 * 不再走独立 IPC——同一批数据主进程只需要供一份，F4 轮询去重的核心就是这处。
 */
export function useDelegateAttentionPolling(): void {
  const entries = useSharedDelegateRoster()
  const setSessionDelegatesWaiting = useUIStore((state) => state.setSessionDelegatesWaiting)
  useEffect(() => {
    const waiting: Record<string, number> = {}
    for (const entry of entries) {
      if (entry.state !== 'running' || !entry.ownerSessionFile) continue
      const key = normalizeSessionFileKey(entry.ownerSessionFile) || entry.ownerSessionFile
      waiting[key] = (waiting[key] ?? 0) + 1
    }
    setSessionDelegatesWaiting(waiting)
  }, [entries, setSessionDelegatesWaiting])
}
