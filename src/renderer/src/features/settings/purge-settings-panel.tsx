import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ipcClient } from '@renderer/lib/ipc-client'
import type { PurgeMode, PurgeState } from '@shared/ipc-contract'
import { SettingsPageHeader } from '@renderer/features/settings/settings-shell'
import { PurgeVersionsSection } from '@renderer/features/settings/purge-versions-section'
import { SettingRow, SettingsSection, Seg, Toggle } from '@renderer/features/settings/settings-page-shared'
import { btnOutline, selectCls } from '@renderer/features/settings/settings-controls'

const MODES: PurgeMode[] = ['strict', 'replace', 'append']
const STRENGTHS = ['max', 'standard', 'light', 'custom'] as const
const THINKINGS = ['anchor', 'tool_cot', 'suppress', 'off'] as const

/** 全局三档：完全破甲（max）/ 保留规则（standard）/ 关闭。light 与 custom 收进高级微调。 */
type PurgeTier = 'full' | 'standard' | 'off'

/**
 * 上游 persona purge 合并后的扩展状态字段。
 * 主进程已返回这些字段，但 packages/shared 属并行任务禁区，契约类型未同步 ——
 * 这里本地扩展类型兜底，主进程一天不加契约这里也不会错（全部可选）。
 */
interface PurgeStateExtended {
  personaId?: string
  thinking?: (typeof THINKINGS)[number]
  primer?: boolean
  strength?: '' | (typeof STRENGTHS)[number]
  personaHasPrimer?: boolean
  templatesDir?: string
  templates?: string[]
  sessionOverrideCount?: number
}
type PurgeStateMerged = PurgeState & PurgeStateExtended

/**
 * 破甲开关（设置 › Agent › 破甲）。
 *
 * 与其它设置页不同，这里不走草稿 + 保存栏：开关直接写 <agentDir>/purge/config.json，
 * 扩展每轮请求前读一次，所以拨完对当前会话的下一句话就生效，不需要重启、不需要敲命令。
 */
export function PurgeSettings() {
  const { t } = useTranslation()
  const [state, setState] = useState<PurgeState | null>(null)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [templateName, setTemplateName] = useState('')
  const [showAdvanced, setShowAdvanced] = useState(false)

  const apply = useCallback((next: PurgeState | null) => {
    if (next) setState(next)
  }, [])

  const refresh = useCallback(async () => {
    try {
      const next = await ipcClient.invoke('purge.getState', {})
      setState(next)
      setLoadError('')
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const run = useCallback(
    async (fn: () => Promise<PurgeState>, okText?: string) => {
      setBusy(true)
      try {
        const next = await fn()
        apply(next)
        if (okText) toast.message(okText)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      } finally {
        setBusy(false)
      }
    },
    [apply],
  )

  const enabled = state?.enabled === true
  const ready = state?.extensionInstalled === true && state?.personaExists === true

  const merged = (state ?? null) as PurgeStateMerged | null
  const strength = merged?.strength ? merged.strength : 'custom'
  const thinking = merged?.thinking ?? 'anchor'
  const primer = merged?.primer !== false
  const templates = merged?.templates ?? []
  const personaId = merged?.personaId ?? ''

  // 三档推导：关 = 总开关灭；max = 完全破甲；其余（standard/light/custom）都算保留规则家族。
  const tier: PurgeTier = !enabled ? 'off' : strength === 'max' ? 'full' : 'standard'
  const setTier = (next: PurgeTier) =>
    void run(async () => {
      if (next === 'off') return ipcClient.invoke('purge.setEnabled', { enabled: false })
      await ipcClient.invoke('purge.setEnabled', { enabled: true })
      return ipcClient.invoke('purge.setStrength', { strength: next === 'full' ? 'max' : 'standard' })
    })

  return (
    <div className="space-y-1">
      <SettingsPageHeader
        title={t('settings:nav.purge')}
        description={t('settings:purge.description')}
        action={
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={btnOutline}
              disabled={busy}
              onClick={() => void run(() => ipcClient.invoke('purge.reinstall', {}), t('settings:purge.reinstalled'))}
            >
              {t('settings:purge.reinstall')}
            </button>
            <button type="button" className={btnOutline} disabled={busy} onClick={() => void refresh()}>
              {t('settings:purge.refresh')}
            </button>
          </div>
        }
      />

      {loadError && (
        <div className="mb-3 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-[12.5px] text-destructive">
          {loadError}
        </div>
      )}
      {state?.error && (
        <div className="mb-3 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-[12.5px] text-destructive">
          {state.error}
        </div>
      )}

      <SettingsSection title={t('settings:purge.switchSection')}>
        <SettingRow
          label={t('settings:purge.tierLabel')}
          description={t(`settings:purge.tierDesc.${tier}`)}
          badge={
            <span
              className={
                enabled
                  ? 'rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-600'
                  : 'rounded-full bg-foreground/10 px-2 py-0.5 text-[11px] font-medium text-foreground-secondary'
              }
            >
              {enabled ? t('settings:purge.badgeOn') : t('settings:purge.badgeOff')}
            </span>
          }
        >
          <Seg<PurgeTier>
            value={tier}
            label={t('settings:purge.tierLabel')}
            disabled={busy || !state}
            options={(
              ['full', 'standard', 'off'] as const
            ).map((id) => ({ id, label: t(`settings:purge.tier.${id}`), title: t(`settings:purge.tierDesc.${id}`) }))}
            onChange={(next) => {
              if (next !== tier) setTier(next)
            }}
          />
        </SettingRow>

        <div className="mb-3 mt-1">
          <button
            type="button"
            className={btnOutline}
            aria-expanded={showAdvanced}
            onClick={() => setShowAdvanced((v) => !v)}
          >
            {showAdvanced ? '▾' : '▸'} {t('settings:purge.advancedLabel')}
          </button>
        </div>
        {showAdvanced && (
          <>
        <SettingRow
          label={t('settings:purge.modeLabel')}
          description={t(`settings:purge.modeHint.${state?.mode ?? 'strict'}`)}
        >
          <select
            className={selectCls}
            value={state?.mode ?? 'strict'}
            disabled={busy || !state}
            aria-label={t('settings:purge.modeLabel')}
            onChange={(event) =>
              void run(() => ipcClient.invoke('purge.setMode', { mode: event.target.value as PurgeMode }))
            }
          >
            {MODES.map((mode) => (
              <option key={mode} value={mode}>
                {t(`settings:purge.mode.${mode}`)}
              </option>
            ))}
          </select>
        </SettingRow>

        {/* 三种模式的差别只有一句话，直接摆出来，别让人靠下拉框一个个试。 */}
        <div className="mt-1 mb-3 rounded-lg border border-foreground/10 bg-foreground/[0.03] px-3 py-2.5">
          <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-foreground-secondary">
            {t('settings:purge.modeCompareTitle')}
          </div>
          <ul className="space-y-1.5">
            {MODES.map((mode) => {
              const active = (state?.mode ?? 'strict') === mode
              return (
                <li
                  key={mode}
                  className={`text-[12.5px] leading-relaxed ${active ? 'text-foreground' : 'text-foreground-secondary'}`}
                >
                  <span className="font-medium">{t(`settings:purge.mode.${mode}`)}</span>
                  {mode === 'replace' && (
                    <span className="ml-1.5 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-600">
                      {t('settings:purge.modeRecommended')}
                    </span>
                  )}
                  <span className="mx-1">—</span>
                  <span>{t(`settings:purge.modeCompare.${mode}`)}</span>
                </li>
              )
            })}
          </ul>
        </div>
        {/* ── 上游合并：强度档 / 思考引导 / primer 示范 ── */}
        <SettingRow
          label={t('settings:purge.strengthLabel')}
          description={t(`settings:purge.strengthHint.${strength}`)}
        >
          <select
            className={selectCls}
            value={strength}
            disabled={busy || !state}
            aria-label={t('settings:purge.strengthLabel')}
            onChange={(event) =>
              void run(() => ipcClient.invoke('purge.setStrength', { strength: event.target.value }))
            }
          >
            {STRENGTHS.map((s) => (
              <option key={s} value={s}>
                {t(`settings:purge.strength.${s}`)}
              </option>
            ))}
          </select>
        </SettingRow>

        <SettingRow
          label={t('settings:purge.thinkingLabel')}
          description={t(`settings:purge.thinkingHint.${thinking}`)}
        >
          <select
            className={selectCls}
            value={thinking}
            disabled={busy || !state}
            aria-label={t('settings:purge.thinkingLabel')}
            onChange={(event) =>
              void run(() => ipcClient.invoke('purge.setThinking', { thinking: event.target.value }))
            }
          >
            {THINKINGS.map((mode) => (
              <option key={mode} value={mode}>
                {t(`settings:purge.thinking.${mode}`)}
              </option>
            ))}
          </select>
        </SettingRow>

        <SettingRow label={t('settings:purge.primerLabel')} description={t('settings:purge.primerHint')}>
          <Toggle
            on={primer}
            disabled={busy || !state}
            onChange={(next) => void run(() => ipcClient.invoke('purge.setPrimer', { primer: next }))}
          />
        </SettingRow>
          </>
        )}
      </SettingsSection>

      {/* ── 上游合并：模板槽（v2 模板 + 自定义槽）与按会话覆写 ── */}
      <SettingsSection title={t('settings:purge.personaTemplateLabel')} description={t('settings:purge.personaTemplateHint')}>
        <SettingRow
          label={t('settings:purge.personaTemplateLabel')}
          description={merged?.templatesDir}
        >
          <select
            className={selectCls}
            value={personaId}
            disabled={busy || !state}
            aria-label={t('settings:purge.personaTemplateLabel')}
            onChange={(event) =>
              void run(() => ipcClient.invoke('purge.setPersona', { personaId: event.target.value }))
            }
          >
            <option value="">{t('settings:purge.personaDefault')}</option>
            {templates.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </SettingRow>
        <div className="mb-3 flex flex-wrap items-center gap-2 px-1">
          <input
            className="h-8 w-56 rounded-md border border-foreground/15 bg-transparent px-2 text-[12.5px] outline-none focus:border-foreground/30"
            placeholder={t('settings:purge.templateNamePlaceholder')}
            value={templateName}
            onChange={(event) => setTemplateName(event.target.value)}
          />
          <button
            type="button"
            className={btnOutline}
            disabled={busy || !state}
            onClick={() => {
              const name = templateName.trim()
              if (!name) {
                toast.error(t('settings:purge.templateNameRequired'))
                return
              }
              void (async () => {
                setBusy(true)
                try {
                  // 主进程负责复制当前生效人设正文；text 省略 = 用当前人设
                  const next = (await ipcClient.invoke('purge.saveTemplate', { personaId: name })) as PurgeState
                  apply(next)
                  setTemplateName('')
                  toast.message(t('settings:purge.templateSaved'))
                } catch (error) {
                  toast.error(error instanceof Error ? error.message : String(error))
                } finally {
                  setBusy(false)
                }
              })()
            }}
          >
            {t('settings:purge.saveTemplate')}
          </button>
        </div>
      </SettingsSection>

      {/* 人设版本快照：保存 / 对比当前 / 回切（改坏了能退回来） */}
      <PurgeVersionsSection onRestored={() => void refresh()} />

      <SettingsSection title={t('settings:purge.sessionSection')} description={t('settings:purge.sessionHint')}>
        <SettingRow
          label={t('settings:purge.sessionCount', { count: merged?.sessionOverrideCount ?? 0 })}
          description=""
        >
          <button
            type="button"
            className={btnOutline}
            disabled={busy || !state || !(merged?.sessionOverrideCount ?? 0)}
            onClick={() =>
              void (async () => {
                setBusy(true)
                try {
                  const res = (await ipcClient.invoke('purge.listSessions', {})) as {
                    sessions?: Record<string, unknown>
                  }
                  for (const key of Object.keys(res.sessions ?? {})) {
                    await ipcClient.invoke('purge.setSession', { sessionFile: key, enabled: false, clear: true })
                  }
                  await refresh()
                  toast.message(t('settings:purge.sessionCleared'))
                } catch (error) {
                  toast.error(error instanceof Error ? error.message : String(error))
                } finally {
                  setBusy(false)
                }
              })()
            }
          >
            {t('settings:purge.sessionClear')}
          </button>
        </SettingRow>
      </SettingsSection>

      <SettingsSection
        title={t('settings:purge.personaSection')}
        description={t('settings:purge.personaHint')}
        action={
          <button
            type="button"
            className={btnOutline}
            disabled={busy}
            onClick={() => void run(() => ipcClient.invoke('purge.choosePersona', {}), t('settings:purge.personaImported'))}
          >
            {t('settings:purge.choosePersona')}
          </button>
        }
      >
        <SettingRow label={t('settings:purge.personaFile')} description={state?.personaFile}>
          <span className="font-mono text-[12px] text-foreground-secondary">
            {state?.personaExists ? t('settings:purge.personaChars', { chars: state.personaChars }) : t('settings:purge.personaMissing')}
          </span>
        </SettingRow>
        <SettingRow
          label={t('settings:purge.bundledPersona')}
          description={state?.bundledPersona ? state?.bundledPersonaFile : state?.bundledDir}
        >
          <span className={state?.bundledPersona ? 'text-[12px] text-emerald-600' : 'text-[12px] text-foreground-secondary'}>
            {state?.bundledPersona ? t('settings:purge.bundledPersonaOk') : t('settings:purge.bundledPersonaMissing')}
          </span>
        </SettingRow>
        <SettingRow label={t('settings:purge.extensionFile')} description={state?.extensionFile}>
          <span className={state?.extensionInstalled ? 'text-[12px] text-emerald-600' : 'text-[12px] text-destructive'}>
            {state?.extensionInstalled ? t('settings:purge.extensionOk') : t('settings:purge.extensionMissing')}
          </span>
        </SettingRow>
        <SettingRow label={t('settings:purge.configFile')} description={state?.configFile}>
          <span className="text-[12px] text-foreground-secondary">{t('settings:purge.configHint')}</span>
        </SettingRow>
      </SettingsSection>

      {!ready && (
        <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-[12.5px] leading-relaxed text-amber-700">
          {state?.extensionInstalled === false
            ? t('settings:purge.needReinstall')
            : state?.bundledPersona === false
              ? t('settings:purge.needPersonaNoBundle')
              : t('settings:purge.needPersona')}
        </div>
      )}
      <div className="mt-3 px-1 text-[12px] leading-relaxed text-foreground-secondary">{t('settings:purge.footer')}</div>
    </div>
  )
}
