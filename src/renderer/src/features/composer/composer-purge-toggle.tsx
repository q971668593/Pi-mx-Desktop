import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ShieldCheck } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'

interface PurgeSessionState {
  enabled: boolean
  personaId?: string
}

/**
 * 破甲按会话开关胶囊：显示当前会话的破甲覆写状态，点击在 启用/停用 间切换。
 * 主进程写 sessions.json，扩展下一轮 agent 自动生效（活会话无需重启）。
 */
export function ComposerPurgeToggle({ sessionFile }: { sessionFile: string | null | undefined }) {
  const { t } = useTranslation('composer')
  const [session, setSession] = useState<PurgeSessionState | null>(null)
  const [globalOn, setGlobalOn] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const fileRef = useRef(sessionFile)
  fileRef.current = sessionFile

  const refresh = useCallback(async () => {
    const file = fileRef.current
    try {
      const [state, listed] = await Promise.all([
        ipcClient.invoke('purge.getState', {}) as Promise<{ enabled?: boolean }>,
        ipcClient.invoke('purge.listSessions', {}) as Promise<{
          sessions?: Record<string, { enabled?: boolean; personaId?: string }>
        }>,
      ])
      setGlobalOn(state?.enabled === true)
      if (!file) {
        setSession(null)
        return
      }
      // 与主进程 normSessionKey 同款归一化（小写+正斜杠）——Windows 上会话文件常见大写盘符。
      const norm = (p: string) => String(p ?? '').trim().replace(/\\/g, '/').toLowerCase()
      const table = listed?.sessions ?? {}
      const hit = Object.entries(table).find(([k]) => norm(k) === norm(file))
      setSession(hit ? { enabled: hit[1]?.enabled === true, personaId: hit[1]?.personaId } : null)
    } catch {
      /* 主进程未就绪或扩展未装：静默 */
    }
  }, [])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 15_000)
    return () => window.clearInterval(timer)
  }, [refresh, sessionFile])

  const toggle = useCallback(async () => {
    const file = fileRef.current
    if (!file || busy) return
    setBusy(true)
    try {
      const next = !(session?.enabled === true)
      await ipcClient.invoke('purge.setSession', { sessionFile: file, enabled: next })
      setSession({ enabled: next, personaId: session?.personaId })
      void refresh()
    } catch {
      /* ignore */
    } finally {
      setBusy(false)
    }
  }, [busy, session, refresh])

  if (!sessionFile) return null
  const on = session?.enabled === true
  const overridden = session !== null
  const title = on
    ? t('composer:purge.sessionOn', '本会话已开启破甲（点击停用）')
    : overridden
      ? t('composer:purge.sessionOffOverride', '本会话已强制停用破甲（点击启用）')
      : globalOn
        ? t('composer:purge.inheritOn', '破甲全局开启，本会话继承（点击本会话停用）')
        : t('composer:purge.inheritOff', '破甲全局关闭（点击本会话启用）')

  return (
    <button
      type="button"
      onClick={() => void toggle()}
      disabled={busy}
      title={title}
      className={cn(
        'flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors',
        on
          ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
          : 'text-foreground-secondary/60 hover:text-foreground-secondary',
        busy && 'opacity-50',
      )}
    >
      <ShieldCheck className="h-3.5 w-3.5" strokeWidth={2} />
      <span>{t('composer:purge.label', '破甲')}</span>
    </button>
  )
}
