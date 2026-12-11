/**
 * 内置网络搜索的 IPC：设置读写、引擎 Key 管理（加密存 secret-store，永不回显）、连通性测试。
 * 搜索执行走 worker→main 的 web-search-tool-bridge，这里只给设置页用。
 */
import { z } from 'zod'
import { registerHandler, registerHandlerWithSchema } from '../registry'
import { readWebSearchSettings, writeWebSearchSettings, keyedEngines } from '../../web-search/config'
import { setWebSearchKey } from '../../secret-store'
import { chainSearch, engineOrder, resetCooldowns } from '../../web-search/chain'
import { bingProvider } from '../../web-search/bing'
import { duckduckgoProvider } from '../../web-search/duckduckgo'
import { searxngProvider } from '../../web-search/searxng'
import { deepseekProvider } from '../../web-search/deepseek'
import { braveProvider, exaProvider, tavilyProvider } from '../../web-search/paid-providers'
import { fetchPage } from '../../web-search/fetch'
import { clearWebSearchCaches } from '../../web-search/cache'
import type { SearchEngineId, SearchProvider } from '../../web-search/types'

const ENGINE_IDS = ['deepseek', 'exa', 'tavily', 'brave', 'bing', 'duckduckgo', 'searxng'] as const
const engineId = z.enum(ENGINE_IDS)

const PROVIDERS: Record<SearchEngineId, SearchProvider> = {
  deepseek: deepseekProvider,
  exa: exaProvider,
  tavily: tavilyProvider,
  brave: braveProvider,
  bing: bingProvider,
  duckduckgo: duckduckgoProvider,
  searxng: searxngProvider,
}

function statusPayload() {
  const settings = readWebSearchSettings()
  const keyed = keyedEngines()
  return {
    ok: true,
    settings,
    order: engineOrder(),
    engines: ENGINE_IDS.map((id) => ({
      id,
      needsKey: !!PROVIDERS[id].needsKey,
      hasKey: keyed.includes(id),
    })),
  }
}

export function registerWebSearchHandlers(): void {
  registerHandler('ipc:webSearch.status', async () => statusPayload())

  registerHandlerWithSchema(
    'ipc:webSearch.settings.set',
    z
      .object({
        enabled: z.boolean().optional(),
        freeEngineOrder: z.array(engineId).max(8).optional(),
        cacheEnabled: z.boolean().optional(),
        defaultCount: z.number().int().min(1).max(10).optional(),
      })
      .strict(),
    async (req) => {
      const current = readWebSearchSettings()
      const freeOnly = (req.freeEngineOrder ?? current.freeEngineOrder).filter((id) => !PROVIDERS[id]?.needsKey)
      writeWebSearchSettings({
        enabled: req.enabled ?? current.enabled,
        freeEngineOrder: freeOnly.length > 0 ? freeOnly : current.freeEngineOrder,
        cacheEnabled: req.cacheEnabled ?? current.cacheEnabled,
        defaultCount: req.defaultCount ?? current.defaultCount,
      })
      return statusPayload()
    },
  )

  registerHandlerWithSchema(
    'ipc:webSearch.key.set',
    z.object({ engine: engineId, apiKey: z.string().max(400) }).strict(),
    async (req) => {
      const provider = PROVIDERS[req.engine]
      if (!provider?.needsKey) return { ok: false, error: 'engine_has_no_key' }
      setWebSearchKey(req.engine, req.apiKey)
      resetCooldowns()
      clearWebSearchCaches()
      return statusPayload()
    },
  )

  registerHandlerWithSchema('ipc:webSearch.key.clear', z.object({ engine: engineId }).strict(), async (req) => {
    setWebSearchKey(req.engine, null)
    return statusPayload()
  })

  registerHandlerWithSchema('ipc:webSearch.caches.clear', z.object({}).strict(), async () => {
    clearWebSearchCaches()
    resetCooldowns()
    return { ok: true }
  })

  // 连通性测试：指定引擎单测，或跑整条回落链。结果只返回条数/标题样例/耗时，不回正文。
  registerHandlerWithSchema(
    'ipc:webSearch.test',
    z.object({ engine: engineId.optional(), query: z.string().min(1).max(200) }).strict(),
    async (req) => {
      const startedAt = Date.now()
      try {
        if (req.engine) {
          const provider = PROVIDERS[req.engine]
          const results = await provider.search(req.query, 3, {})
          return {
            ok: results.length > 0,
            engine: req.engine,
            ms: Date.now() - startedAt,
            count: results.length,
            sample: results.slice(0, 3).map((r) => ({ title: r.title.slice(0, 80), url: r.url.slice(0, 200) })),
            ...(results.length === 0 ? { error: 'no_results' } : {}),
          }
        }
        const chain = await chainSearch(req.query, 3)
        return {
          ok: true,
          engine: chain.engine,
          ms: Date.now() - startedAt,
          count: chain.results.length,
          sample: chain.results.slice(0, 3).map((r) => ({ title: r.title.slice(0, 80), url: r.url.slice(0, 200) })),
          attempts: chain.attempts,
        }
      } catch (error) {
        return {
          ok: false,
          engine: req.engine ?? null,
          ms: Date.now() - startedAt,
          error: error instanceof Error ? error.message.slice(0, 200) : String(error),
        }
      }
    },
  )

  registerHandlerWithSchema('ipc:webSearch.fetch.test', z.object({ url: z.string().url().max(2000) }).strict(), async (req) => {
    const startedAt = Date.now()
    try {
      const page = await fetchPage(req.url)
      return {
        ok: true,
        ms: Date.now() - startedAt,
        title: page.title.slice(0, 120),
        textLength: page.textLength,
        preview: page.markdown.slice(0, 300),
      }
    } catch (error) {
      return { ok: false, ms: Date.now() - startedAt, error: error instanceof Error ? error.message.slice(0, 200) : String(error) }
    }
  })
}
