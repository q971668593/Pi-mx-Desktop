// Exa / Tavily / Brave — paid engines with free monthly tiers, all key-required.
// Each is small enough to share one file; they only activate when the user stored a key.

import type { SearchOpts, SearchProvider, SearchResult } from './types'

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  const linkAbort = () => controller.abort()
  signal?.addEventListener('abort', linkAbort)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`http_${response.status}:${text.slice(0, 120)}`)
    }
    return await response.json()
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', linkAbort)
  }
}

export const exaProvider: SearchProvider = {
  id: 'exa',
  needsKey: true,
  async search(query, count, opts: SearchOpts): Promise<SearchResult[]> {
    if (!opts.apiKey) throw new Error('exa_key_missing')
    const data = (await postJson(
      'https://api.exa.ai/search',
      { 'x-api-key': opts.apiKey },
      { query, numResults: count, type: 'auto' },
      20000,
      opts.signal,
    )) as { results?: { title?: string; url?: string; text?: string; publishedDate?: string }[] }
    const hits = Array.isArray(data.results) ? data.results : []
    const out: SearchResult[] = []
    for (const hit of hits) {
      if (out.length >= count) break
      if (!hit.url) continue
      out.push({
        title: (hit.title || '').slice(0, 200),
        url: hit.url,
        description: (hit.text || '').replace(/\s+/g, ' ').trim().slice(0, 400),
        source: hostnameOf(hit.url),
        engine: 'exa',
        date: hit.publishedDate,
      })
    }
    if (out.length === 0) throw new Error('exa_no_results')
    return out
  },
}

export const tavilyProvider: SearchProvider = {
  id: 'tavily',
  needsKey: true,
  async search(query, count, opts: SearchOpts): Promise<SearchResult[]> {
    if (!opts.apiKey) throw new Error('tavily_key_missing')
    const data = (await postJson(
      'https://api.tavily.com/search',
      { Authorization: `Bearer ${opts.apiKey}` },
      { query, max_results: count, search_depth: 'basic' },
      20000,
      opts.signal,
    )) as { results?: { title?: string; url?: string; content?: string; published_date?: string }[] }
    const hits = Array.isArray(data.results) ? data.results : []
    const out: SearchResult[] = []
    for (const hit of hits) {
      if (out.length >= count) break
      if (!hit.url) continue
      out.push({
        title: (hit.title || '').slice(0, 200),
        url: hit.url,
        description: (hit.content || '').replace(/\s+/g, ' ').trim().slice(0, 400),
        source: hostnameOf(hit.url),
        engine: 'tavily',
        date: hit.published_date,
      })
    }
    if (out.length === 0) throw new Error('tavily_no_results')
    return out
  },
}

export const braveProvider: SearchProvider = {
  id: 'brave',
  needsKey: true,
  async search(query, count, opts: SearchOpts): Promise<SearchResult[]> {
    if (!opts.apiKey) throw new Error('brave_key_missing')
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 20000)
    const linkAbort = () => controller.abort()
    opts.signal?.addEventListener('abort', linkAbort)
    try {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`
      const response = await fetch(url, {
        headers: { Accept: 'application/json', 'X-Subscription-Token': opts.apiKey },
        signal: controller.signal,
      })
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new Error(`brave_http_${response.status}:${text.slice(0, 120)}`)
      }
      const data = (await response.json()) as {
        web?: { results?: { title?: string; url?: string; description?: string; age?: string }[] }
      }
      const hits = data.web?.results ?? []
      const out: SearchResult[] = []
      for (const hit of hits) {
        if (out.length >= count) break
        if (!hit.url) continue
        out.push({
          title: (hit.title || '').replace(/<[^>]+>/g, '').slice(0, 200),
          url: hit.url,
          description: (hit.description || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 400),
          source: hostnameOf(hit.url),
          engine: 'brave',
          date: hit.age,
        })
      }
      if (out.length === 0) throw new Error('brave_no_results')
      return out
    } finally {
      clearTimeout(timeout)
      opts.signal?.removeEventListener('abort', linkAbort)
    }
  },
}
