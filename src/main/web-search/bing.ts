// Bing (cn.bing.com) — free, keyless, HTTP+parse. Adapted from open-webSearch (Apache-2.0).
// Uses cheerio for tolerant HTML parsing.

import * as cheerio from 'cheerio'
import type { SearchOpts, SearchProvider, SearchResult } from './types'

const BING_BASE_URL = 'https://cn.bing.com/search'

const FALLBACK_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'Cache-Control': 'no-cache',
  Pragma: 'no-cache',
  'Upgrade-Insecure-Requests': '1',
}

const BOT_KEYWORDS = ['captcha', 'verification', 'verify you are human', 'access denied', 'blocked', 'rate limit', 'too many requests', '请验证', '验证码', '人机验证']

function normalizeWs(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function decodeBingRedirectTarget(url: URL): string {
  const encoded = url.searchParams.get('u')?.trim()
  if (!encoded) return ''
  const payload = encoded.startsWith('a1') ? encoded.slice(2) : encoded
  try {
    const decoded = Buffer.from(payload, 'base64url').toString('utf8').trim()
    if (decoded.startsWith('http://') || decoded.startsWith('https://')) return decoded
  } catch {
    /* ignore */
  }
  return ''
}

function sanitizeBingUrl(rawUrl?: string): string {
  if (!rawUrl) return ''
  let resolved = rawUrl.trim()
  if (!resolved) return ''
  if (resolved.startsWith('//')) {
    resolved = `https:${resolved}`
  } else if (resolved.startsWith('/')) {
    if (resolved.startsWith('/search') || resolved.startsWith('/ck/a') || resolved.startsWith('/newtabredir')) return ''
    resolved = `https://cn.bing.com${resolved}`
  }
  if (!resolved.startsWith('http://') && !resolved.startsWith('https://')) return ''
  try {
    const url = new URL(resolved)
    const host = url.hostname.toLowerCase()
    const path = url.pathname.toLowerCase()
    if (host.endsWith('bing.com') && path.startsWith('/ck/a')) {
      const decoded = decodeBingRedirectTarget(url)
      return decoded ? sanitizeBingUrl(decoded) : ''
    }
    if (host.endsWith('bing.com') && (path.startsWith('/search') || path.startsWith('/newtabredir'))) return ''
    ;['utm_source', 'utm_medium', 'utm_campaign', 'ref', 'source'].forEach((p) => url.searchParams.delete(p))
    return url.toString()
  } catch {
    return ''
  }
}

const RESULT_SELECTORS = [
  '#b_results > li.b_algo',
  '#b_results > li.b_ans',
  '#b_results > li:not(.b_ad):not(.b_pag):not(.b_msg)',
  '#b_topw > li.b_algo',
  '.b_algo',
  '.b_ans',
]

function extractTitle($: cheerio.CheerioAPI, element: cheerio.Cheerio<any>, fallbackUrl: string, index: number): string {
  const candidate = normalizeWs(
    element.find('h2 a').first().text() ||
      element.find('.b_tpcn .tptt').first().text() ||
      element.find('.b_title a').first().text() ||
      element.find('a').first().text() ||
      element.find('h2, h3, .b_title, .tptt').first().text(),
  )
  if (candidate) return candidate.slice(0, 200)
  if (fallbackUrl) {
    try {
      return `Result from ${new URL(fallbackUrl).hostname}`
    } catch {
      /* noop */
    }
  }
  return normalizeWs(element.text()).slice(0, 50) || `Result ${index + 1}`
}

function extractDescription(element: cheerio.Cheerio<any>, title: string): string {
  const direct = normalizeWs(
    element.find('.b_caption p').first().text() ||
      element.find('.b_caption').first().text() ||
      element.find('.b_snippet, .b_lineclamp2, .b_lineclamp3').first().text(),
  )
  if (direct) return direct.slice(0, 400)
  const fallback = normalizeWs(element.text()).replace(title, '').trim()
  return fallback.slice(0, 400)
}

function extractSource(element: cheerio.Cheerio<any>, url: string): string {
  const sourceText = normalizeWs(
    element.find('.b_tpcn').first().text() ||
      element.find('.b_attribution cite').first().text() ||
      element.find('cite').first().text(),
  )
  if (sourceText) return sourceText.slice(0, 200)
  if (!url) return ''
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

export function parseBingSearchResults(htmlContent: string, limit: number): SearchResult[] {
  const $ = cheerio.load(htmlContent)
  const results: SearchResult[] = []
  const seen = new Set<string>()

  for (const selector of RESULT_SELECTORS) {
    $(selector).each((index, node) => {
      if (results.length >= limit) return false
      const element = $(node)
      if (element.hasClass('b_ad') || element.closest('.b_ad').length > 0 || element.hasClass('b_pag') || element.hasClass('b_msg')) return

      const titleLink = element.find('h2 a, .b_title a, a.tilk, a[target="_blank"]').first()
      const url = sanitizeBingUrl(titleLink.attr('href') || titleLink.attr('redirecturl') || titleLink.attr('data-h'))
      if (!url || seen.has(url)) return

      const title = extractTitle($, element, url, index)
      const description = extractDescription(element, title)
      if (!title && !description) return

      seen.add(url)
      results.push({
        title,
        url,
        description,
        source: extractSource(element, url),
        engine: 'bing',
      })
    })
    if (results.length >= limit) break
  }

  return results.slice(0, limit)
}

function analyzeBlocked(html: string): { blocked: boolean; detected: string[] } {
  const normalized = html.toLowerCase()
  const detected = BOT_KEYWORDS.filter((k) => normalized.includes(k))
  const hasResults = parseBingSearchResults(html, 1).length > 0
  const blocked = !hasResults && detected.length >= 2
  return { blocked, detected }
}

export const bingProvider: SearchProvider = {
  id: 'bing',
  needsKey: false,
  async search(query, count, opts: SearchOpts): Promise<SearchResult[]> {
    const url = `${BING_BASE_URL}?q=${encodeURIComponent(query)}&setlang=zh-CN&ensearch=0&first=1`
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    const linkAbort = () => controller.abort()
    opts.signal?.addEventListener('abort', linkAbort)
    try {
      const response = await fetch(url, {
        headers: FALLBACK_HEADERS,
        signal: controller.signal,
        redirect: 'follow',
      })
      if (!response.ok) {
        throw new Error(`bing_http_${response.status}`)
      }
      const html = await response.text()
      const state = analyzeBlocked(html)
      if (state.blocked) {
        throw new Error(`bing_blocked:${state.detected.join(',')}`)
      }
      const results = parseBingSearchResults(html, count)
      if (results.length === 0) {
        throw new Error('bing_no_results')
      }
      return results
    } finally {
      clearTimeout(timeout)
      opts.signal?.removeEventListener('abort', linkAbort)
    }
  },
}
