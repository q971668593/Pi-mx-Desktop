// Unified types for the built-in web-search chain.

export type SearchResult = {
  title: string
  url: string
  description: string
  source: string
  /** Which engine produced this hit (informational, not used for ranking). */
  engine: string
  /** ISO date string when the engine reports one. */
  date?: string
}

export type SearchEngineId =
  | 'deepseek'
  | 'exa'
  | 'tavily'
  | 'brave'
  | 'bing'
  | 'duckduckgo'
  | 'searxng'

export interface SearchProvider {
  id: SearchEngineId
  /** True when this provider needs an API key to be usable. */
  needsKey: boolean
  /**
   * Run a search. Implementations must throw on hard failure so the chain can fall through.
   * They should return an empty array when the engine answers but has no hits.
   */
  search(query: string, count: number, opts: SearchOpts): Promise<SearchResult[]>
}

export type SearchOpts = {
  /** API key for paid engines. Ignored by free engines. */
  apiKey?: string
  /** Abort signal from the caller. */
  signal?: AbortSignal
  /** Market hint, e.g. zh-CN. Free engines use it for localization. */
  market?: string
}

/** Per-family cooldown entry so a captcha/429 does not hammer the same engine. */
export type CooldownEntry = {
  until: number
  reason: string
}
