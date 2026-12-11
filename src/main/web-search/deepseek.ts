// DeepSeek search API — paid (¥5 / 1000 successful calls), same key as the DeepSeek
// model provider. Docs: https://api-docs.deepseek.com/zh-cn/guides/search/
// POST https://api.deepseek.com/v1/tools/search with Bearer auth.

import type { SearchOpts, SearchProvider, SearchResult } from './types'

const ENDPOINT = 'https://api.deepseek.com/v1/tools/search'

type DeepSeekHit = {
  title?: string
  url?: string
  snippet?: string
  summary?: string
  content?: string
  site_name?: string
  date?: string
}

type DeepSeekResponse = {
  results?: DeepSeekHit[]
}

export const deepseekProvider: SearchProvider = {
  id: 'deepseek',
  needsKey: true,
  async search(query, count, opts: SearchOpts): Promise<SearchResult[]> {
    if (!opts.apiKey) {
      throw new Error('deepseek_key_missing')
    }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 20000)
    const linkAbort = () => controller.abort()
    opts.signal?.addEventListener('abort', linkAbort)
    try {
      const response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opts.apiKey}`,
        },
        body: JSON.stringify({
          query,
          count: Math.min(Math.max(count, 1), 50),
          need_content: false,
        }),
        signal: controller.signal,
      })
      if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new Error(`deepseek_http_${response.status}:${body.slice(0, 120)}`)
      }
      const data = (await response.json()) as DeepSeekResponse
      const hits = Array.isArray(data.results) ? data.results : []
      const results: SearchResult[] = []
      const seen = new Set<string>()
      for (const hit of hits) {
        if (results.length >= count) break
        const url = typeof hit.url === 'string' ? hit.url : ''
        if (!url || seen.has(url)) continue
        seen.add(url)
        let source = hit.site_name || ''
        if (!source) {
          try {
            source = new URL(url).hostname
          } catch {
            /* noop */
          }
        }
        results.push({
          title: (hit.title || '').slice(0, 200),
          url,
          description: (hit.summary || hit.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 400),
          source,
          engine: 'deepseek',
          date: typeof hit.date === 'string' ? hit.date : undefined,
        })
      }
      if (results.length === 0) {
        throw new Error('deepseek_no_results')
      }
      return results
    } finally {
      clearTimeout(timeout)
      opts.signal?.removeEventListener('abort', linkAbort)
    }
  },
}
