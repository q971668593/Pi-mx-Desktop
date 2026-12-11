// DuckDuckGo — free, keyless. Uses the html endpoint; DDG answers 202 with a bot wall
// for some clients, so failures must throw and let the chain fall through.

import * as cheerio from 'cheerio'
import type { SearchOpts, SearchProvider, SearchResult } from './types'

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
}

function normalizeWs(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function decodeDdgUrl(rawHref: string): string {
  // DDG wraps targets as //duckduckgo.com/l/?uddg=<encoded>
  try {
    const url = new URL(rawHref, 'https://duckduckgo.com')
    const uddg = url.searchParams.get('uddg')
    if (uddg) return decodeURIComponent(uddg)
    if (url.hostname.endsWith('duckduckgo.com')) return ''
    return url.toString()
  } catch {
    return ''
  }
}

export function parseDuckDuckGoResults(html: string, limit: number): SearchResult[] {
  const $ = cheerio.load(html)
  const results: SearchResult[] = []
  const seen = new Set<string>()

  $('.result').each((index, node) => {
    if (results.length >= limit) return false
    const element = $(node)
    // Ads share the .result layout; they carry a result--ad marker class.
    if (element.hasClass('result--ad') || element.hasClass('ad') || element.find('.result--ad').length > 0) return
    const link = element.find('.result__a').first()
    const href = decodeDdgUrl(link.attr('href') || '')
    if (!href || seen.has(href)) return
    const title = normalizeWs(link.text()).slice(0, 200)
    const snippet = normalizeWs(element.find('.result__snippet').first().text()).slice(0, 400)
    if (!title && !snippet) return
    seen.add(href)
    let source = ''
    try {
      source = new URL(href).hostname
    } catch {
      /* noop */
    }
    results.push({ title, url: href, description: snippet, source, engine: 'duckduckgo' })
  })

  return results.slice(0, limit)
}

export const duckduckgoProvider: SearchProvider = {
  id: 'duckduckgo',
  needsKey: false,
  async search(query, count, opts: SearchOpts): Promise<SearchResult[]> {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    const linkAbort = () => controller.abort()
    opts.signal?.addEventListener('abort', linkAbort)
    try {
      const response = await fetch('https://html.duckduckgo.com/html/', {
        method: 'POST',
        headers: { ...HEADERS, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `q=${encodeURIComponent(query)}`,
        signal: controller.signal,
        redirect: 'follow',
      })
      if (!response.ok) {
        throw new Error(`ddg_http_${response.status}`)
      }
      const html = await response.text()
      const results = parseDuckDuckGoResults(html, count)
      if (results.length === 0) {
        throw new Error('ddg_no_results')
      }
      return results
    } finally {
      clearTimeout(timeout)
      opts.signal?.removeEventListener('abort', linkAbort)
    }
  },
}
