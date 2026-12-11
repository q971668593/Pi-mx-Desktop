// Engine chain: free engines in the user's order first; keyed paid engines are the fallback.
// Per-engine cooldown after bot-wall / rate-limit errors so the next query skips them.

import type { CooldownEntry, SearchEngineId, SearchOpts, SearchProvider, SearchResult } from './types'
import { bingProvider } from './bing'
import { duckduckgoProvider } from './duckduckgo'
import { searxngProvider } from './searxng'
import { deepseekProvider } from './deepseek'
import { braveProvider, exaProvider, tavilyProvider } from './paid-providers'
import { keyedEngines, keyForEngine, readWebSearchSettings } from './config'

const COOLDOWN_MS = 10 * 60 * 1000

const cooldowns = new Map<SearchEngineId, CooldownEntry>()

const ALL_PROVIDERS: Record<SearchEngineId, SearchProvider> = {
  deepseek: deepseekProvider,
  exa: exaProvider,
  tavily: tavilyProvider,
  brave: braveProvider,
  bing: bingProvider,
  duckduckgo: duckduckgoProvider,
  searxng: searxngProvider,
}

function coolingDown(id: SearchEngineId): boolean {
  const entry = cooldowns.get(id)
  if (!entry) return false
  if (entry.until <= Date.now()) {
    cooldowns.delete(id)
    return false
  }
  return true
}

function shouldCooldown(error: Error): boolean {
  const message = error.message.toLowerCase()
  return (
    message.includes('blocked') ||
    message.includes('captcha') ||
    message.includes('http_429') ||
    message.includes('http_403') ||
    message.includes('rate limit')
  )
}

function noteFailure(id: SearchEngineId, error: Error): void {
  if (shouldCooldown(error)) {
    cooldowns.set(id, { until: Date.now() + COOLDOWN_MS, reason: error.message.slice(0, 80) })
  }
}

export function resetCooldowns(): void {
  cooldowns.clear()
}

/** The effective order for the next query, given stored keys and the user's free order. */
export function engineOrder(): SearchEngineId[] {
  const settings = readWebSearchSettings()
  const free = settings.freeEngineOrder.filter((id) => !ALL_PROVIDERS[id]?.needsKey)
  const paid = keyedEngines().filter((id) => ALL_PROVIDERS[id]?.needsKey)
  const order: SearchEngineId[] = []
  for (const id of [...free, ...paid]) {
    if (!order.includes(id) && ALL_PROVIDERS[id]) order.push(id)
  }
  // Free engines are the last-resort safety net even when the user removed them from the list.
  for (const id of ['bing', 'duckduckgo', 'searxng'] as const) {
    if (!order.includes(id)) order.push(id)
  }
  return order
}

export type ChainResult = {
  results: SearchResult[]
  engine: SearchEngineId
  /** Engines that were tried before the winner, with their error reasons. */
  attempts: { engine: SearchEngineId; error: string }[]
}

export async function chainSearch(query: string, count: number, signal?: AbortSignal): Promise<ChainResult> {
  const attempts: { engine: SearchEngineId; error: string }[] = []
  for (const id of engineOrder()) {
    if (coolingDown(id)) {
      attempts.push({ engine: id, error: 'cooling_down' })
      continue
    }
    const provider = ALL_PROVIDERS[id]
    const opts: SearchOpts = { signal, apiKey: keyForEngine(id) ?? undefined, market: 'zh-CN' }
    try {
      const results = await provider.search(query, count, opts)
      if (results.length > 0) {
        return { results, engine: id, attempts }
      }
      attempts.push({ engine: id, error: 'empty' })
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      noteFailure(id, err)
      attempts.push({ engine: id, error: err.message.slice(0, 120) })
      if (signal?.aborted) throw err
    }
  }
  const detail = attempts.map((a) => `${a.engine}:${a.error}`).join('; ')
  throw new Error(`all_engines_failed:${detail}`)
}
