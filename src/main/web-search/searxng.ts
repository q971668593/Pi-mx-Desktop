// SearXNG public instances — free, keyless JSON meta-search. Instances come and go,
// so a small rotation list with per-instance failure memory is required.

import type { SearchOpts, SearchProvider, SearchResult } from './types'

/** Public instances verified to answer format=json. Order = preference. */
const DEFAULT_INSTANCES = [
  'https://searx.be',
  'https://search.inetol.net',
  'https://searxng.site',
]

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  Accept: 'application/json',
}

/** Instances that recently failed are skipped for this long. */
const FAIL_COOLDOWN_MS = 10 * 60 * 1000
const failures = new Map<string, number>()

type SearxHit = {
  url?: string
  title?: string
  content?: string
  engine?: string
  publishedDate?: string
}

function instanceDown(instance: string): boolean {
  const at = failures.get(instance)
  return typeof at === 'number' && Date.now() - at < FAIL_COOLDOWN_MS
}

function noteFailure(instance: string): void {
  failures.set(instance, Date.now())
}

function noteSuccess(instance: string): void {
  failures.delete(instance)
}

export function resetSearxFailures(): void {
  failures.clear()
}

async function queryInstance(instance: string, query: string, count: number, signal?: AbortSignal): Promise<SearchResult[]> {
  const url = `${instance}/search?q=${encodeURIComponent(query)}&format=json&language=zh-CN`
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 12000)
  const linkAbort = () => controller.abort()
  signal?.addEventListener('abort', linkAbort)
  try {
    const response = await fetch(url, { headers: HEADERS, signal: controller.signal })
    if (!response.ok) {
      throw new Error(`searxng_http_${response.status}`)
    }
    const data = (await response.json()) as { results?: SearxHit[] }
    const hits = Array.isArray(data.results) ? data.results : []
    const out: SearchResult[] = []
    const seen = new Set<string>()
    for (const hit of hits) {
      if (out.length >= count) break
      const hitUrl = typeof hit.url === 'string' ? hit.url : ''
      if (!hitUrl || seen.has(hitUrl)) continue
      seen.add(hitUrl)
      let source = ''
      try {
        source = new URL(hitUrl).hostname
      } catch {
        /* noop */
      }
      out.push({
        title: (hit.title || '').slice(0, 200),
        url: hitUrl,
        description: (hit.content || '').replace(/\s+/g, ' ').trim().slice(0, 400),
        source,
        engine: 'searxng',
        date: typeof hit.publishedDate === 'string' ? hit.publishedDate : undefined,
      })
    }
    return out
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', linkAbort)
  }
}

export const searxngProvider: SearchProvider = {
  id: 'searxng',
  needsKey: false,
  async search(query, count, opts: SearchOpts): Promise<SearchResult[]> {
    const instances = DEFAULT_INSTANCES.filter((instance) => !instanceDown(instance))
    if (instances.length === 0) {
      throw new Error('searxng_all_instances_cooling_down')
    }
    let lastError: Error | null = null
    for (const instance of instances) {
      try {
        const results = await queryInstance(instance, query, count, opts.signal)
        if (results.length > 0) {
          noteSuccess(instance)
          return results
        }
        lastError = new Error('searxng_no_results')
      } catch (error) {
        noteFailure(instance)
        lastError = error instanceof Error ? error : new Error(String(error))
      }
    }
    throw lastError ?? new Error('searxng_failed')
  },
}
