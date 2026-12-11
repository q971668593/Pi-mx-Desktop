// Free web-page fetcher: download HTML, extract main content with Readability, convert to
// Markdown with Turndown. JS-rendered shells that yield no text are reported as such so the
// caller can suggest the built-in browser instead.

import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'
import TurndownService from 'turndown'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36'
const MAX_BYTES = 4 * 1024 * 1024
const TIMEOUT_MS = 15000

export type FetchedPage = {
  url: string
  title: string
  /** Markdown body, already full-length; the caller truncates for the model. */
  markdown: string
  textLength: number
}

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
})
turndown.remove(['script', 'style', 'noscript', 'iframe', 'form'])

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return true
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true
  const m = host.match(/^172\.(\d+)\./)
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true
  return false
}

export async function fetchPage(url: string, signal?: AbortSignal): Promise<FetchedPage> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('fetch_invalid_url')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('fetch_unsupported_protocol')
  }
  if (isPrivateHost(parsed.hostname)) {
    throw new Error('fetch_private_host_blocked')
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS)
  const linkAbort = () => controller.abort()
  signal?.addEventListener('abort', linkAbort)
  try {
    const response = await fetch(parsed.toString(), {
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
      signal: controller.signal,
      redirect: 'follow',
    })
    if (!response.ok) {
      throw new Error(`fetch_http_${response.status}`)
    }
    const contentType = response.headers.get('content-type') || ''
    if (!contentType.includes('html') && !contentType.includes('text/plain') && contentType !== '') {
      throw new Error(`fetch_unsupported_type:${contentType.split(';')[0]}`)
    }
    const reader = response.body?.getReader()
    if (!reader) {
      throw new Error('fetch_empty_body')
    }
    const chunks: Uint8Array[] = []
    let received = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > MAX_BYTES) {
        throw new Error('fetch_too_large')
      }
      chunks.push(value)
    }
    const html = new TextDecoder('utf-8').decode(Buffer.concat(chunks.map((c) => Buffer.from(c))))

    const { document } = parseHTML(html)
    // Drop obvious noise before Readability scores the document.
    for (const sel of ['script', 'style', 'noscript', 'iframe', 'form', 'nav', 'footer', 'header[role="banner"]']) {
      for (const node of Array.from(document.querySelectorAll(sel))) {
        node.remove()
      }
    }
    const base = document.createElement('base')
    base.setAttribute('href', parsed.toString())
    document.head?.appendChild(base)

    const article = new Readability(document as unknown as Document).parse()
    const rawHtml = article?.content || ''
    const markdown = rawHtml
      ? turndown.turndown(rawHtml).replace(/\n{3,}/g, '\n\n').trim()
      : normalizePlainText(document.body?.textContent || '')
    if (!markdown) {
      throw new Error('fetch_no_content:js_rendered_or_empty')
    }
    return {
      url: response.url || parsed.toString(),
      title: (article?.title || document.title || '').trim(),
      markdown,
      textLength: markdown.length,
    }
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', linkAbort)
  }
}

function normalizePlainText(text: string): string {
  return text.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim()
}
