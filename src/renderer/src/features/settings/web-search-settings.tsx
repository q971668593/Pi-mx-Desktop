import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import { SettingRow, SettingsSection } from './settings-page-shared'
import { btnOutline, btnPrimary, inputCls } from './settings-controls'

/**
 * 设置 → 网络搜索。
 *
 * 免费链顺序（必应/DuckDuckGo/SearXNG）+ 付费引擎 Key（DeepSeek/Exa/Tavily/Brave，填了自动置顶）
 * + 开关/缓存/默认条数 + 连通性测试。Key 走加密 secret-store，只显示「已配置/未配置」。
 */

type EngineInfo = { id: string; needsKey: boolean; hasKey: boolean }
type Settings = { enabled: boolean; freeEngineOrder: string[]; cacheEnabled: boolean; defaultCount: number }
type StatusPayload = { settings: Settings; order: string[]; engines: EngineInfo[] }
type TestResult = { ok: boolean; engine?: string | null; ms?: number; count?: number; error?: string; sample?: { title: string; url: string }[]; attempts?: { engine: string; error: string }[] }

const FREE_ENGINES = ['bing', 'duckduckgo', 'searxng'] as const
const PAID_ENGINES = ['deepseek', 'exa', 'tavily', 'brave'] as const

const wideInputCls = `${inputCls} min-w-[16rem] sm:min-w-[22rem]`

async function call<T = StatusPayload>(channel: string, request?: unknown): Promise<(T & { ok?: boolean }) | null> {
  try {
    return (await ipcClient.invoke(channel, request)) as T & { ok?: boolean }
  } catch {
    return null
  }
}

export function WebSearchSettings({ showHeading = true }: { showHeading?: boolean } = {}) {
  const { t } = useTranslation()
  const [payload, setPayload] = useState<StatusPayload | null>(null)
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({})
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [testing, setTesting] = useState<string | null>(null) // 'chain' | engine id
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({})

  async function load() {
    const res = await call('webSearch.status')
    if (res?.settings) setPayload(res as unknown as StatusPayload)
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function saveSettings(patch: Partial<Settings>) {
    const res = await call('webSearch.settings.set', patch)
    if (res?.settings) setPayload(res as unknown as StatusPayload)
  }

  async function saveKey(engine: string) {
    const key = (keyDrafts[engine] || '').trim()
    if (!key) return
    setSavingKey(engine)
    const res = await call('webSearch.key.set', { engine, apiKey: key })
    setSavingKey(null)
    if (res?.settings) {
      setPayload(res as unknown as StatusPayload)
      setKeyDrafts((prev) => ({ ...prev, [engine]: '' }))
      toast.success(t('settings:webSearch.keySaved'))
    } else {
      toast.error(t('settings:webSearch.keySaveFailed'))
    }
  }

  async function clearKey(engine: string) {
    const res = await call('webSearch.key.clear', { engine })
    if (res?.settings) {
      setPayload(res as unknown as StatusPayload)
      toast.success(t('settings:webSearch.keyCleared'))
    }
  }

  async function runTest(target: string) {
    const q = query.trim() || '今日新闻'
    setTesting(target)
    const res = await call<TestResult>('webSearch.test', { query: q, ...(target === 'chain' ? {} : { engine: target }) })
    setTestResults((prev) => ({ ...prev, [target]: (res as TestResult) ?? { ok: false, error: 'ipc_failed' } }))
    setTesting(null)
  }

  async function clearCaches() {
    await call('webSearch.caches.clear', {})
    toast.success(t('settings:webSearch.cacheCleared'))
  }

  const settings = payload?.settings
  const engines = payload?.engines ?? []
  const engineInfo = (id: string) => engines.find((e) => e.id === id)

  function moveFree(id: string, dir: -1 | 1) {
    if (!settings) return
    const order = [...settings.freeEngineOrder]
    const idx = order.indexOf(id)
    const swap = idx + dir
    if (idx < 0 || swap < 0 || swap >= order.length) return
    ;[order[idx], order[swap]] = [order[swap], order[idx]]
    void saveSettings({ freeEngineOrder: order })
  }

  function renderTestBadge(target: string) {
    const result = testResults[target]
    if (!result) return null
    return (
      <div className={`mt-1 text-xs leading-5 ${result.ok ? 'text-emerald-600' : 'text-amber-600'}`}>
        <span className="font-medium">{result.ok ? t('settings:webSearch.testOk') : t('settings:webSearch.testFail')}</span>
        {result.ms != null ? ` · ${t('settings:webSearch.testResultMs', { ms: result.ms, count: result.count ?? 0 })}` : ''}
        {result.error ? <div className="break-all text-muted-foreground">{result.error}</div> : null}
        {result.sample && result.sample.length > 0 ? (
          <div className="mt-0.5 text-muted-foreground">
            {result.sample.map((s) => s.title).join(' / ')}
          </div>
        ) : null}
        {result.attempts && result.attempts.length > 0 ? (
          <details className="mt-0.5">
            <summary className="cursor-pointer text-muted-foreground">{t('settings:webSearch.testAttempts')}</summary>
            <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-[11px]">
              {result.attempts.map((a) => `${a.engine}: ${a.error}`).join('\n')}
            </pre>
          </details>
        ) : null}
      </div>
    )
  }

  return (
    <Section title={t('settings:webSearch.title')} description={t('settings:webSearch.description')} showHeading={showHeading}>
      {settings ? (
        <>
          <SettingRow label={t('settings:webSearch.enabled')} description={t('settings:webSearch.enabledHint')}>
            <input
              type="checkbox"
              className="h-4 w-4 accent-[var(--accent)]"
              aria-label={t('settings:webSearch.enabled')}
              checked={settings.enabled}
              onChange={(event) => void saveSettings({ enabled: event.target.checked })}
            />
          </SettingRow>

          <SettingRow label={t('settings:webSearch.defaultCount')} description={t('settings:webSearch.defaultCountHint')}>
            <input
              type="number"
              min={1}
              max={10}
              className={inputCls}
              aria-label={t('settings:webSearch.defaultCount')}
              value={settings.defaultCount}
              onChange={(event) => {
                const value = Number(event.target.value)
                if (value >= 1 && value <= 10) void saveSettings({ defaultCount: value })
              }}
            />
          </SettingRow>

          <SettingRow label={t('settings:webSearch.cache')} description={t('settings:webSearch.cacheHint')}>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[var(--accent)]"
                aria-label={t('settings:webSearch.cache')}
                checked={settings.cacheEnabled}
                onChange={(event) => void saveSettings({ cacheEnabled: event.target.checked })}
              />
              <button type="button" className={btnOutline} onClick={() => void clearCaches()}>
                {t('settings:webSearch.cacheClear')}
              </button>
            </div>
          </SettingRow>

          <SettingRow label={t('settings:webSearch.freeOrder')} description={t('settings:webSearch.freeOrderHint')}>
            <div className="flex flex-col gap-1.5">
              {settings.freeEngineOrder.map((id, idx) => (
                <div key={id} className="flex items-center gap-2">
                  <span className="w-4 text-center text-xs text-muted-foreground">{idx + 1}</span>
                  <span className="min-w-[9rem] text-sm">{t(`settings:webSearch.engineNames.${id}`)}</span>
                  <button type="button" className={cn(btnOutline, 'shrink-0')} disabled={idx === 0} onClick={() => moveFree(id, -1)} aria-label="move up">
                    ↑
                  </button>
                  <button type="button" className={cn(btnOutline, 'shrink-0')} disabled={idx === settings.freeEngineOrder.length - 1} onClick={() => moveFree(id, 1)} aria-label="move down">
                    ↓
                  </button>
                  <button type="button" className={cn(btnOutline, 'shrink-0')} disabled={testing === id} onClick={() => void runTest(id)}>
                    {testing === id ? t('settings:webSearch.testRunning') : t('settings:webSearch.testEngine')}
                  </button>
                  {renderTestBadge(id) ? <span className="text-xs">{null}</span> : null}
                </div>
              ))}
              {FREE_ENGINES.filter((id) => !settings.freeEngineOrder.includes(id)).length > 0 ? (
                <div className="text-xs text-muted-foreground">
                  {FREE_ENGINES.filter((id) => !settings.freeEngineOrder.includes(id))
                    .map((id) => t(`settings:webSearch.engineNames.${id}`))
                    .join('、')}{' '}
                  — 不在列表里也会作最后兜底
                </div>
              ) : null}
              {settings.freeEngineOrder.map((id) => (testResults[id] ? <div key={`r-${id}`}>{renderTestBadge(id)}</div> : null))}
            </div>
          </SettingRow>

          <div className="pt-2">
            <div className="mb-1 text-sm font-medium">{t('settings:webSearch.paidSection')}</div>
            <div className="mb-3 text-xs leading-5 text-muted-foreground">{t('settings:webSearch.paidHint')}</div>
            {PAID_ENGINES.map((id) => {
              const info = engineInfo(id)
              return (
                <SettingRow
                  key={id}
                  label={t(`settings:webSearch.engineNames.${id}`)}
                  description={t(`settings:webSearch.engineNotes.${id}`)}
                  badge={
                    <span className={info?.hasKey ? 'text-emerald-600' : 'text-muted-foreground'}>
                      {info?.hasKey ? t('settings:webSearch.keySet') : t('settings:webSearch.keyUnset')}
                    </span>
                  }
                >
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center gap-2">
                      <input
                        type="password"
                        className={wideInputCls}
                        aria-label={`${id} key`}
                        placeholder={t('settings:webSearch.keyPlaceholder')}
                        value={keyDrafts[id] ?? ''}
                        onChange={(event) => setKeyDrafts((prev) => ({ ...prev, [id]: event.target.value }))}
                      />
                      <button type="button" className={cn(btnPrimary, 'shrink-0')} disabled={savingKey === id || !(keyDrafts[id] || '').trim()} onClick={() => void saveKey(id)}>
                        {t('settings:webSearch.keySave')}
                      </button>
                      {info?.hasKey ? (
                        <button type="button" className={cn(btnOutline, 'shrink-0')} onClick={() => void clearKey(id)}>
                          {t('settings:webSearch.keyClear')}
                        </button>
                      ) : null}
                      <button type="button" className={cn(btnOutline, 'shrink-0')} disabled={testing === id} onClick={() => void runTest(id)}>
                        {testing === id ? t('settings:webSearch.testRunning') : t('settings:webSearch.testEngine')}
                      </button>
                    </div>
                    {renderTestBadge(id)}
                  </div>
                </SettingRow>
              )
            })}
          </div>

          <div className="pt-2">
            <div className="mb-2 text-sm font-medium">{t('settings:webSearch.testSection')}</div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                className={wideInputCls}
                aria-label={t('settings:webSearch.testQuery')}
                placeholder={t('settings:webSearch.testQueryPlaceholder')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <button type="button" className={btnPrimary} disabled={testing === 'chain'} onClick={() => void runTest('chain')}>
                {testing === 'chain' ? t('settings:webSearch.testRunning') : t('settings:webSearch.testChain')}
              </button>
            </div>
            {renderTestBadge('chain')}
            {payload?.order?.length ? (
              <div className="mt-2 text-xs text-muted-foreground">
                当前回落链顺序：{payload.order.map((id) => t(`settings:webSearch.engineNames.${id}`)).join(' → ')}
              </div>
            ) : null}
          </div>
        </>
      ) : (
        <div className="text-sm text-muted-foreground">…</div>
      )}
    </Section>
  )
}

function Section({
  title,
  description,
  showHeading,
  children,
}: {
  title: string
  description: string
  showHeading: boolean
  children: ReactNode
}) {
  if (showHeading) return <SettingsSection title={title} description={description}>{children}</SettingsSection>
  return (
    <section className="settings-section">
      <div className="settings-section-rows settings-card">{children}</div>
    </section>
  )
}
