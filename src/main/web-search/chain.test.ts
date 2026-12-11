import { beforeEach, describe, expect, it, vi } from 'vitest'

// 链逻辑测试：mock config 模块与所有 provider，只验证顺序/回落/冷却行为。
const mocks = vi.hoisted(() => ({
  settings: { enabled: true, freeEngineOrder: ['bing', 'duckduckgo', 'searxng'], cacheEnabled: true, defaultCount: 5 },
  keys: {} as Record<string, string | undefined>,
  searches: {} as Record<string, ReturnType<typeof vi.fn>>,
}))

vi.mock('./config', () => ({
  readWebSearchSettings: () => mocks.settings,
  keyedEngines: () => Object.keys(mocks.keys).filter((k) => mocks.keys[k]),
  keyForEngine: (id: string) => mocks.keys[id] ?? null,
}))

function provider(id: string, needsKey: boolean) {
  mocks.searches[id] = vi.fn()
  const impl = mocks.searches[id] as unknown as (...args: unknown[]) => unknown
  return { id, needsKey, search: (...args: unknown[]) => impl(...args) }
}

vi.mock('./bing', () => ({ bingProvider: provider('bing', false) }))
vi.mock('./duckduckgo', () => ({ duckduckgoProvider: provider('duckduckgo', false) }))
vi.mock('./searxng', () => ({ searxngProvider: provider('searxng', false) }))
vi.mock('./deepseek', () => ({ deepseekProvider: provider('deepseek', true) }))
vi.mock('./paid-providers', () => ({
  exaProvider: provider('exa', true),
  tavilyProvider: provider('tavily', true),
  braveProvider: provider('brave', true),
}))

const { chainSearch, engineOrder, resetCooldowns } = await import('./chain')

function hit(engine: string) {
  return [{ title: 't', url: 'https://example.com', description: 'd', source: 'example.com', engine }]
}

describe('web-search engine chain', () => {
  beforeEach(() => {
    resetCooldowns()
    mocks.keys = {}
    mocks.settings.freeEngineOrder = ['bing', 'duckduckgo', 'searxng']
    for (const fn of Object.values(mocks.searches)) fn.mockReset()
  })

  it('order is free engines first when no keys, with all three always present', () => {
    expect(engineOrder()).toEqual(['bing', 'duckduckgo', 'searxng'])
  })

  it('keyed paid engines fall behind the free order as the last-resort fallback', () => {
    mocks.keys = { deepseek: 'k' }
    expect(engineOrder()).toEqual(['bing', 'duckduckgo', 'searxng', 'deepseek'])
  })

  it('removed free engines still act as a last-resort tail', () => {
    mocks.settings.freeEngineOrder = ['duckduckgo']
    expect(engineOrder()).toEqual(['duckduckgo', 'bing', 'searxng'])
  })

  it('returns results from the first engine that produces any', async () => {
    mocks.searches.bing.mockResolvedValue(hit('bing'))
    const result = await chainSearch('q', 5)
    expect(result.engine).toBe('bing')
    expect(mocks.searches.duckduckgo).not.toHaveBeenCalled()
  })

  it('falls through engines that fail', async () => {
    mocks.searches.bing.mockRejectedValue(new Error('bing_blocked: captcha detected'))
    mocks.searches.duckduckgo.mockResolvedValue(hit('duckduckgo'))
    const result = await chainSearch('q', 5)
    expect(result.engine).toBe('duckduckgo')
    expect(result.attempts[0].engine).toBe('bing')
  })

  it('falls through engines returning empty results without cooling them down', async () => {
    mocks.searches.bing.mockResolvedValue([])
    mocks.searches.duckduckgo.mockResolvedValue(hit('duckduckgo'))
    await chainSearch('q', 5)
    // niche query legitimately empty — bing must NOT be in cooldown for the next query
    mocks.searches.bing.mockResolvedValue(hit('bing'))
    const again = await chainSearch('q2', 5)
    expect(again.engine).toBe('bing')
  })

  it('cools down a bot-walled engine so the next query skips it', async () => {
    mocks.searches.bing.mockRejectedValue(new Error('bing_blocked: captcha detected'))
    mocks.searches.duckduckgo.mockResolvedValue(hit('duckduckgo'))
    await chainSearch('q', 5)
    mocks.searches.bing.mockClear()
    await chainSearch('q2', 5)
    expect(mocks.searches.bing).not.toHaveBeenCalled()
  })

  it('throws all_engines_failed with per-engine reasons when everything fails', async () => {
    mocks.searches.bing.mockRejectedValue(new Error('bing_http_429'))
    mocks.searches.duckduckgo.mockRejectedValue(new Error('ddg_no_results'))
    mocks.searches.searxng.mockRejectedValue(new Error('fetch failed'))
    await expect(chainSearch('q', 5)).rejects.toThrow(/all_engines_failed/)
    await expect(chainSearch('q', 5)).rejects.toThrow(/bing:/)
  })
})
