/**
 * 设置 → 通用 → 会话默认能力开关。
 * 新对话（从未动过工具菜单的会话）按这里的默认启动；会话内仍可在输入框「工具」里单独开关。
 * 与 composer-tools-menu 的会话级开关互不冲突：会话级一旦动过就以会话自己的记忆为准。
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { CapabilityId } from '@shared/capabilities'
import { normalizeCapabilities } from '@shared/capabilities'
import { ipcClient } from '@renderer/lib/ipc-client'
import {
  capabilitiesToDefaultsRecord,
  defaultsRecordToCapabilities,
  setUserDefaultCapabilities,
  userDefaultCapabilities,
  loadSessionCapabilities,
} from '@renderer/lib/session-capabilities'
import { SettingRow, SettingsSection } from '@renderer/features/settings/settings-page-shared'
import { Switch } from '@renderer/components/ui/switch'
import { cn } from '@renderer/lib/utils'

/** 有独立开关的能力；浏览器三态单独渲染（browser/chrome 互斥）。 */
const TOGGLE_CAPS: CapabilityId[] = ['pi-ui', 'web-search', 'computer', 'work-team']
const BROWSER_MODES = ['off', 'builtin', 'chrome'] as const
type BrowserMode = (typeof BROWSER_MODES)[number]

export function CapabilityDefaultsSection() {
  const { t } = useTranslation()
  const [caps, setCaps] = useState<CapabilityId[] | null>(null)

  useEffect(() => {
    void loadSessionCapabilities()
    void ipcClient
      .invoke('settings.get', { key: 'capabilityDefaults' })
      .then((res: { settings?: { capabilityDefaults?: Record<string, unknown> } } | undefined) => {
        const list = defaultsRecordToCapabilities(res?.settings?.capabilityDefaults)
        // 没配过 → 跟随当前生效默认（出厂或已加载的用户默认）
        setCaps(list ?? userDefaultCapabilities())
      })
      .catch(() => setCaps(userDefaultCapabilities()))
  }, [])

  const persist = (next: CapabilityId[]) => {
    setCaps(next)
    setUserDefaultCapabilities(next)
    void ipcClient
      .invoke('settings.set', { key: 'capabilityDefaults', value: capabilitiesToDefaultsRecord(next) })
      .catch(() => {})
  }

  const toggle = (id: CapabilityId, on: boolean) => {
    if (!caps) return
    const next = on ? normalizeCapabilities([...caps, id]) : caps.filter((c) => c !== id)
    persist(next)
  }

  const browserMode: BrowserMode = caps?.includes('chrome') ? 'chrome' : caps?.includes('browser') ? 'builtin' : 'off'
  const pickBrowser = (mode: BrowserMode) => {
    if (!caps) return
    const base = caps.filter((id) => id !== 'browser' && id !== 'chrome')
    persist(mode === 'off' ? base : [...base, mode === 'builtin' ? 'browser' : 'chrome'])
  }

  if (!caps) return null

  return (
    <SettingsSection
      title={t('settings:capabilityDefaults.title')}
      description={t('settings:capabilityDefaults.description')}
    >
      {TOGGLE_CAPS.map((id) => (
        <SettingRow
          key={id}
          label={t(`composer:tools.items.${id}.name`)}
          description={t(`composer:tools.items.${id}.desc`)}
        >
          <Switch
            checked={caps.includes(id)}
            aria-label={t(`composer:tools.items.${id}.name`)}
            onCheckedChange={(on) => toggle(id, on)}
          />
        </SettingRow>
      ))}
      <SettingRow
        label={t('composer:tools.browserMode.label')}
        description={t('composer:tools.browserMode.desc.' + browserMode)}
      >
        <div role="radiogroup" aria-label={t('composer:tools.browserMode.label')} className="flex rounded-md border border-border/60 p-0.5">
          {BROWSER_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={browserMode === mode}
              onClick={() => pickBrowser(mode)}
              className={cn(
                'whitespace-nowrap rounded px-2 py-1 text-[12px] transition-colors',
                browserMode === mode ? 'bg-primary text-primary-foreground' : 'text-foreground-secondary hover:bg-[var(--bg-hover)]',
              )}
            >
              {t(`composer:tools.browserMode.${mode}`)}
            </button>
          ))}
        </div>
      </SettingRow>
    </SettingsSection>
  )
}
