// Reads the web-search settings from config-store plus keys from the encrypted secret store.
// Shape is deliberately small; the settings UI writes the same shape via IPC.

import { configStore } from '../config-store'
import { getWebSearchKey } from '../secret-store'
import type { SearchEngineId } from './types'

export type WebSearchSettings = {
  enabled: boolean
  /** Free engines in the user's preferred order; keyed paid engines are the fallback behind them. */
  freeEngineOrder: SearchEngineId[]
  /** Cache toggle (default on). */
  cacheEnabled: boolean
  /** Default result count when the model does not pass one. */
  defaultCount: number
}

const DEFAULT_SETTINGS: WebSearchSettings = {
  enabled: true,
  freeEngineOrder: ['bing', 'duckduckgo', 'searxng'],
  cacheEnabled: true,
  defaultCount: 5,
}

type RawShape = Partial<{
  enabled: boolean
  freeEngineOrder: string[]
  cacheEnabled: boolean
  defaultCount: number
}>

const ENGINE_IDS: SearchEngineId[] = ['deepseek', 'exa', 'tavily', 'brave', 'bing', 'duckduckgo', 'searxng']

export function readWebSearchSettings(): WebSearchSettings {
  const raw = configStore.get('webSearch') ?? {}
  const order = Array.isArray(raw.freeEngineOrder)
    ? raw.freeEngineOrder.filter((id): id is SearchEngineId => ENGINE_IDS.includes(id as SearchEngineId))
    : DEFAULT_SETTINGS.freeEngineOrder
  return {
    enabled: raw.enabled !== false,
    freeEngineOrder: order.length > 0 ? order : DEFAULT_SETTINGS.freeEngineOrder,
    cacheEnabled: raw.cacheEnabled !== false,
    defaultCount: typeof raw.defaultCount === 'number' && raw.defaultCount >= 1 && raw.defaultCount <= 10 ? Math.round(raw.defaultCount) : DEFAULT_SETTINGS.defaultCount,
  }
}

export function writeWebSearchSettings(next: WebSearchSettings): void {
  configStore.set('webSearch', {
    enabled: next.enabled,
    freeEngineOrder: next.freeEngineOrder,
    cacheEnabled: next.cacheEnabled,
    defaultCount: next.defaultCount,
  })
}

/** Which paid engines currently have a stored key. */
export function keyedEngines(): SearchEngineId[] {
  const keyed: SearchEngineId[] = []
  for (const id of ['deepseek', 'exa', 'tavily', 'brave'] as const) {
    if (getWebSearchKey(id)) keyed.push(id)
  }
  return keyed
}

export function keyForEngine(id: SearchEngineId): string | null {
  return getWebSearchKey(id)
}
