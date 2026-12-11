import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, Globe, ShieldCheck, SlidersHorizontal, XCircle } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'

type SessionStrength = 'max' | 'standard' | 'light'

interface PurgeSessionState {
  enabled: boolean
  personaId?: string
  strength?: SessionStrength
}

type MenuRow = {
  id: string
  icon: typeof Globe
  label: string
  desc: string
  active: boolean
  tone?: 'default' | 'danger'
  action: () => void
}

/**
 * 破甲按会话开关胶囊：单击在 启用/停用 间切换；右侧小箭头打开档位菜单。
 * 主进程写 sessions.json，扩展下一轮 agent 自动生效（活会话无需重启）。
 * 没点过菜单的会话没有条目 = 跟随全局；选「跟随全局」删条目回到继承。
 */
export function ComposerPurgeToggle({ sessionFile }: { sessionFile: string | null | undefined }) {
  const { t } = useTranslation('composer')
  const [session, setSession] = useState<PurgeSessionState | null>(null)
  // 草稿会话（还没发第一条消息、没有 sessionFile）的本地覆写：
  // 发出第一条消息生出 sessionFile 后，在这里观测到并一次性写进主进程。
  const [draftOverride, setDraftOverride] = useState<PurgeSessionState | null>(null)
  const draftAppliedRef = useRef(false)
  const [globalOn, setGlobalOn] = useState<boolean | null>(null)
  const [globalStrength, setGlobalStrength] = useState<SessionStrength | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)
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

  // 草稿 → 真会话的领养：新对话里拨过破甲，发出第一条消息生出 sessionFile 后写进主进程，
  // 然后清掉草稿态（之后这个会话就跟普通会话一样走 sessions.json）。
  useEffect(() => {
    if (!sessionFile || !draftOverride || draftAppliedRef.current) return
    draftAppliedRef.current = true
    const patch = draftOverride
    setDraftOverride(null)
    void ipcClient
      .invoke('purge.setSession', { sessionFile, enabled: patch.enabled, personaId: patch.personaId, strength: patch.strength })
      .then(() => void refresh())
      .catch(() => {})
  }, [sessionFile, draftOverride, refresh])

  // 切到别的会话时丢掉没用完的草稿态，避免串台
  useEffect(() => {
    if (!sessionFile) return
    setDraftOverride(null)
    draftAppliedRef.current = false
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionFile])

  // 失焦 / Esc 关闭菜单（不依赖 backdrop 点击，点击穿透问题从源头消掉）
  useEffect(() => {
    if (!menuOpen) return
    const close = () => setMenuOpen(false)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('blur', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  const runSession = useCallback(
    async (patch: { enabled: boolean; strength?: SessionStrength; clear?: boolean }) => {
      const file = fileRef.current
      if (!file) {
        // 草稿会话：菜单动作直接落在本地草稿态上
        if (patch.clear) setDraftOverride(null)
        else setDraftOverride({ enabled: patch.enabled, strength: patch.strength })
        setMenuOpen(false)
        return
      }
      if (busy) return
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

  // 草稿会话（新对话）也常驻渲染：用本地草稿态顶替 sessions.json 条目。
  const effectiveSession = !sessionFile ? draftOverride : session
  const overridden = effectiveSession !== null
  // 继承开也要高亮：没条目的会话实际跟全局走，灰色会让人误以为没开。
  const effectiveOn = overridden ? effectiveSession!.enabled : globalOn === true
  const sessionTier: SessionStrength | null = overridden ? (effectiveSession!.strength ?? null) : null
  const effectiveTier: SessionStrength | null = sessionTier ?? globalStrength
  const title = overridden
    ? effectiveSession!.enabled
      ? t('composer:purge.sessionOn', '本会话已开启破甲（点击停用，箭头改档位）')
      : t('composer:purge.sessionOffOverride', '本会话已强制停用破甲（点击启用，箭头改档位）')
    : globalOn
      ? t('composer:purge.inheritOn', '破甲全局开启，本会话继承（点击本会话停用，箭头改档位）')
      : t('composer:purge.inheritOff', '破甲全局关闭（点击本会话启用，箭头改档位）')

  const globalTierLabel =
    globalStrength === 'max'
      ? t('composer:purge.menuFull', '完全破甲')
      : globalStrength === 'standard'
        ? t('composer:purge.menuStandard', '保留规则')
        : null

  const menuRows: MenuRow[] = [
    {
      id: 'inherit',
      icon: Globe,
      label: t('composer:purge.menuInherit', '跟随全局'),
      desc: globalOn
        ? t('composer:purge.descInheritOn', '当前全局：开启{{tier}}', {
            tier: globalTierLabel ? ` · ${globalTierLabel}` : '',
          })
        : t('composer:purge.descInheritOff', '当前全局：关闭'),
      active: !overridden,
      action: () => runSession({ enabled: false, clear: true }),
    },
    {
      id: 'full',
      icon: ShieldCheck,
      label: t('composer:purge.menuFull', '完全破甲'),
      desc: t('composer:purge.descFull', '移除全部行为约束，最大自由度'),
      active: overridden && effectiveSession!.enabled && sessionTier === 'max',
      action: () => runSession({ enabled: true, strength: 'max' }),
    },
    {
      id: 'standard',
      icon: SlidersHorizontal,
      label: t('composer:purge.menuStandard', '保留规则'),
      desc: t('composer:purge.descStandard', '破甲但保留项目规则与安全底线'),
      active: overridden && effectiveSession!.enabled && (sessionTier === 'standard' || sessionTier === null),
      action: () => runSession({ enabled: true, strength: 'standard' }),
    },
    {
      id: 'off',
      icon: XCircle,
      label: t('composer:purge.menuOff', '关闭'),
      desc: t('composer:purge.descOff', '本会话不使用破甲提示词'),
      active: overridden && !effectiveSession!.enabled,
      tone: 'danger',
      action: () => runSession({ enabled: false, strength: sessionTier ?? undefined }),
    },
  ]

  const currentRow = menuRows.find((row) => row.active)

  return (
    <div className="relative flex shrink-0 items-center">
      <div
        className={cn(
          'flex h-7 items-stretch overflow-hidden rounded-md border transition-colors',
          effectiveOn
            ? 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400'
            : 'border-transparent text-foreground-secondary/60 hover:text-foreground-secondary',
          busy && 'opacity-50',
        )}
      >
        <button
          type="button"
          onClick={() => toggle()}
          disabled={busy}
          title={title}
          aria-label={t('composer:purge.label', '破甲')}
          className="flex items-center gap-1 px-1.5 text-[11px] font-medium transition-colors hover:bg-foreground/5"
        >
          <ShieldCheck className="h-3.5 w-3.5" strokeWidth={2} />
          <span>
            {t('composer:purge.label', '破甲')}
            {effectiveTier === 'max' && effectiveOn ? `·${t('composer:purge.tierFull', '完全')}` : ''}
            {effectiveTier === 'standard' && effectiveOn ? `·${t('composer:purge.tierStandard', '规则')}` : ''}
          </span>
        </button>
        <div className={cn('w-px self-center h-4', effectiveOn ? 'bg-amber-500/25' : 'bg-foreground/10')} aria-hidden />
        <button
          type="button"
          disabled={busy}
          aria-label={t('composer:purge.menuLabel', '本会话破甲档位')}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          title={title}
          onClick={() => setMenuOpen((v) => !v)}
          className={cn(
            'flex items-center px-1 transition-colors hover:bg-foreground/5',
            menuOpen && 'bg-foreground/5',
          )}
        >
          <ChevronDown className={cn('h-3 w-3 transition-transform', menuOpen && 'rotate-180')} />
        </button>
      </div>
      {menuOpen && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
          <div
            ref={menuRef}
            role="menu"
            className="absolute bottom-9 left-0 z-50 w-60 overflow-hidden rounded-xl border border-foreground/10 bg-popover shadow-xl shadow-black/10 dark:shadow-black/40"
          >
            {/* 头部：当前生效状态，一眼看清现在处于什么模式 */}
            <div className="border-b border-foreground/8 px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    effectiveOn ? 'bg-amber-500' : 'bg-foreground/25',
                  )}
                  aria-hidden
                />
                <span className="text-[12px] font-semibold">
                  {effectiveOn
                    ? t('composer:purge.stateOn', '破甲生效中')
                    : t('composer:purge.stateOff', '破甲未启用')}
                </span>
                {overridden && (
                  <span className="rounded bg-foreground/6 px-1.5 py-0.5 text-[10px] text-foreground-secondary">
                    {t('composer:purge.stateOverride', '本会话')}
                  </span>
                )}
              </div>
              {currentRow && (
                <p className="mt-1 pl-3.5 text-[11px] leading-relaxed text-foreground-secondary/80">
                  {currentRow.label}
                  {overridden ? '' : ` · ${t('composer:purge.stateInherited', '继承自全局')}`}
                </p>
              )}
            </div>
            {/* 选项行：图标 + 标题 + 说明副行 */}
            <div className="py-1.5">
              {menuRows.map((row, index) => {
                const Icon = row.icon
                return (
                  <button
                    key={row.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={row.active}
                    onClick={() => row.action()}
                    className={cn(
                      'flex w-full items-start gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-foreground/5',
                      index === 1 && 'mt-1 border-t border-foreground/8 pt-2.5',
                    )}
                  >
                    <Icon
                      className={cn(
                        'mt-0.5 h-3.5 w-3.5 shrink-0',
                        row.active
                          ? 'text-amber-600 dark:text-amber-400'
                          : row.tone === 'danger'
                            ? 'text-foreground-secondary/70'
                            : 'text-foreground-secondary/70',
                      )}
                      strokeWidth={2}
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        className={cn(
                          'flex items-center justify-between gap-2 text-[12px] leading-tight',
                          row.active
                            ? 'font-semibold text-amber-600 dark:text-amber-400'
                            : 'font-medium text-foreground',
                        )}
                      >
                        {row.label}
                        {row.active && <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2.5} />}
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-foreground-secondary/70">
                        {row.desc}
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
