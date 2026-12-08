import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ShieldCheck } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'

type SessionStrength = 'max' | 'standard' | 'light'

interface PurgeSessionState {
  enabled: boolean
  personaId?: string
  strength?: SessionStrength
}

/**
 * 破甲按会话开关胶囊：单击在 启用/停用 间切换；右键（或小箭头）选本会话档位。
 * 主进程写 sessions.json，扩展下一轮 agent 自动生效（活会话无需重启）。
 * 没点过菜单的会话没有条目 = 跟随全局；选「跟随全局」删条目回到继承。
 */
export function ComposerPurgeToggle({ sessionFile }: { sessionFile: string | null | undefined }) {
  const { t } = useTranslation('composer')
  const [session, setSession] = useState<PurgeSessionState | null>(null)
  const [globalOn, setGlobalOn] = useState<boolean | null>(null)
  const [globalStrength, setGlobalStrength] = useState<SessionStrength | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const fileRef = useRef(sessionFile)
  fileRef.current = sessionFile

  const refresh = useCallback(async () => {
    const file = fileRef.current
    try {
      const [state, listed] = await Promise.all([
        ipcClient.invoke('purge.getState', {}) as Promise<{ enabled?: boolean; strength?: string }>,
        ipcClient.invoke('purge.listSessions', {}) as Promise<{
          sessions?: Record<string, { enabled?: boolean; personaId?: string; strength?: string }>
        }>,
      ])
      setGlobalOn(state?.enabled === true)
      const gs = state?.strength
      setGlobalStrength(gs === 'max' || gs === 'standard' || gs === 'light' ? gs : null)
      if (!file) {
        setSession(null)
        return
      }
      // 与主进程 normSessionKey 同款归一化（小写+正斜杠）——Windows 上会话文件常见大写盘符。
      const norm = (p: string) => String(p ?? '').trim().replace(/\\/g, '/').toLowerCase()
      const table = listed?.sessions ?? {}
      const hit = Object.entries(table).find(([k]) => norm(k) === norm(file))
      if (!hit) {
        setSession(null)
        return
      }
      const rec = hit[1] ?? {}
      const st = rec.strength
      setSession({
        enabled: rec.enabled === true,
        personaId: rec.personaId,
        strength: st === 'max' || st === 'standard' || st === 'light' ? st : undefined,
      })
    } catch {
      /* 主进程未就绪或扩展未装：静默 */
    }
  }, [])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 15_000)
    return () => window.clearInterval(timer)
  }, [refresh, sessionFile])

  useEffect(() => {
    if (!menuOpen) return
    const close = () => setMenuOpen(false)
    window.addEventListener('blur', close)
    return () => window.removeEventListener('blur', close)
  }, [menuOpen])

  const runSession = useCallback(
    async (patch: { enabled: boolean; strength?: SessionStrength; clear?: boolean }) => {
      const file = fileRef.current
      if (!file || busy) return
      setBusy(true)
      try {
        await ipcClient.invoke('purge.setSession', { sessionFile: file, ...patch })
        await refresh()
      } catch {
        /* ignore */
      } finally {
        setBusy(false)
        setMenuOpen(false)
      }
    },
    [busy, refresh],
  )

  const toggle = useCallback(() => {
    // 单击：只翻开/关，强度不动（没条目时写一条 enabled:true 的显式开启）。
    void runSession({ enabled: !(session?.enabled === true), strength: session?.strength })
  }, [runSession, session])

  if (!sessionFile) return null
  const overridden = session !== null
  // 继承开也要高亮：没条目的会话实际跟全局走，灰色会让人误以为没开。
  const effectiveOn = overridden ? session.enabled : globalOn === true
  const sessionTier: SessionStrength | null = overridden ? (session.strength ?? null) : null
  const effectiveTier: SessionStrength | null = sessionTier ?? globalStrength
  const title = overridden
    ? session.enabled
      ? t('composer:purge.sessionOn', '本会话已开启破甲（点击停用，右键改档位）')
      : t('composer:purge.sessionOffOverride', '本会话已强制停用破甲（点击启用，右键改档位）')
    : globalOn
      ? t('composer:purge.inheritOn', '破甲全局开启，本会话继承（点击本会话停用，右键改档位）')
      : t('composer:purge.inheritOff', '破甲全局关闭（点击本会话启用，右键改档位）')

  const menuItems: { id: string; label: string; active: boolean; action: () => void }[] = [
    {
      id: 'inherit',
      label: t('composer:purge.menuInherit', '跟随全局'),
      active: !overridden,
      action: () => runSession({ enabled: false, clear: true }),
    },
    {
      id: 'full',
      label: t('composer:purge.menuFull', '完全破甲'),
      active: overridden && session.enabled && sessionTier === 'max',
      action: () => runSession({ enabled: true, strength: 'max' }),
    },
    {
      id: 'standard',
      label: t('composer:purge.menuStandard', '保留规则'),
      active: overridden && session.enabled && (sessionTier === 'standard' || sessionTier === null),
      action: () => runSession({ enabled: true, strength: 'standard' }),
    },
    {
      id: 'off',
      label: t('composer:purge.menuOff', '关闭'),
      active: overridden && !session.enabled,
      action: () => runSession({ enabled: false, strength: sessionTier ?? undefined }),
    },
  ]

  return (
    <div className="relative flex shrink-0 items-center">
      <button
        type="button"
        onClick={() => toggle()}
        onContextMenu={(e) => {
          e.preventDefault()
          setMenuOpen((v) => !v)
        }}
        disabled={busy}
        title={title}
        aria-label={t('composer:purge.label', '破甲')}
        className={cn(
          'flex h-7 items-center gap-1 rounded-md rounded-r-none px-1.5 text-[11px] font-medium transition-colors',
          effectiveOn
            ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
            : 'text-foreground-secondary/60 hover:text-foreground-secondary',
          busy && 'opacity-50',
        )}
      >
        <ShieldCheck className="h-3.5 w-3.5" strokeWidth={2} />
        <span>
          {t('composer:purge.label', '破甲')}
          {effectiveTier === 'max' && effectiveOn ? `·${t('composer:purge.tierFull', '完全')}` : ''}
          {effectiveTier === 'standard' && effectiveOn ? `·${t('composer:purge.tierStandard', '规则')}` : ''}
        </span>
      </button>
      <button
        type="button"
        disabled={busy}
        aria-label={t('composer:purge.menuLabel', '本会话破甲档位')}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        title={title}
        onClick={() => setMenuOpen((v) => !v)}
        className={cn(
          'flex h-7 items-center rounded-md rounded-l-none px-0.5 text-[10px] transition-colors',
          effectiveOn
            ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
            : 'text-foreground-secondary/60 hover:text-foreground-secondary',
          busy && 'opacity-50',
        )}
      >
        ▾
      </button>
      {menuOpen && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
          <div
            role="menu"
            className="absolute bottom-8 left-0 z-50 min-w-32 overflow-hidden rounded-lg border border-foreground/10 bg-background py-1 shadow-lg"
          >
            {menuItems.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitemradio"
                aria-checked={item.active}
                onClick={() => item.action()}
                className={cn(
                  'flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-[12px] transition-colors hover:bg-foreground/5',
                  item.active ? 'font-medium text-amber-600 dark:text-amber-400' : 'text-foreground',
                )}
              >
                {item.label}
                {item.active && <span aria-hidden>✓</span>}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
