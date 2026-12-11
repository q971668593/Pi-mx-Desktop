import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseBingSearchResults } from './bing'
import { parseDuckDuckGoResults } from './duckduckgo'
import { clearWebSearchCaches, cachedSearch } from './cache'

describe('parseBingSearchResults (cn.bing.com fixture)', () => {
  const html = readFileSync(join(__dirname, '__fixtures__', 'bing-cn.html'), 'utf-8')

  it('parses organic results with title/url/description', () => {
    const results = parseBingSearchResults(html, 10)
    expect(results.length).toBeGreaterThanOrEqual(5)
    for (const r of results) {
      expect(r.title.length).toBeGreaterThan(0)
      expect(r.url).toMatch(/^https?:\/\//)
      expect(r.engine).toBe('bing')
    }
  })

  it('respects the limit', () => {
    expect(parseBingSearchResults(html, 3)).toHaveLength(3)
  })

  it('never returns bing redirect or search links', () => {
    const results = parseBingSearchResults(html, 20)
    for (const r of results) {
      expect(r.url).not.toContain('bing.com/ck/a')
      expect(r.url).not.toContain('bing.com/search')
    }
  })

  it('decodes base64 redirect targets when present', () => {
    const target = 'https://example.com/some/page'
    const encoded = `a1${Buffer.from(target, 'utf8').toString('base64url')}`
    const fixture = `<html><body><ul id="b_results"><li class="b_algo"><h2><a href="https://cn.bing.com/ck/a?u=${encoded}">T</a></h2><div class="b_caption"><p>D</p></div></li></ul></body></html>`
    const results = parseBingSearchResults(fixture, 5)
    expect(results).toHaveLength(1)
    expect(results[0].url).toBe(target)
  })

  it('returns nothing for a bot-wall page', () => {
    const wall = '<html><body>captcha verification 验证码 人机验证</body></html>'
    expect(parseBingSearchResults(wall, 5)).toHaveLength(0)
  })
})

describe('parseDuckDuckGoResults', () => {
  it('parses result links and decodes uddg targets', () => {
    const target = 'https://example.com/post'
    const fixture = `<html><body>
      <div class="result results_links">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(target)}">Example Post</a>
        <div class="result__snippet">A snippet about the post</div>
      </div>
    </body></html>`
    const results = parseDuckDuckGoResults(fixture, 5)
    expect(results).toHaveLength(1)
    expect(results[0].url).toBe(target)
    expect(results[0].title).toBe('Example Post')
    expect(results[0].description).toContain('snippet')
  })

  it('skips ad entries', () => {
    const fixture = `<html><body>
      <div class="result results_links result--ad">
        <a class="result__a" href="https://ad.example.com">Ad</a>
      </div>
    </body></html>`
    expect(parseDuckDuckGoResults(fixture, 5)).toHaveLength(0)
  })
})

describe('web-search cache', () => {
  it('serves a repeat query from cache without calling produce again', async () => {
    clearWebSearchCaches()
    let calls = 0
    const produce = async () => {
      calls += 1
      return 'result'
    }
    const first = await cachedSearch('same query', 5, produce)
    const second = await cachedSearch('same query', 5, produce)
    expect(first).toBe('result')
    expect(second).toBe('result')
    expect(calls).toBe(1)
  })

  it('keys by count', async () => {
    clearWebSearchCaches()
    let calls = 0
    const produce = async () => {
      calls += 1
      return calls
    }
    await cachedSearch('q', 5, produce)
    await cachedSearch('q', 3, produce)
    expect(calls).toBe(2)
  })

  it('dedupes concurrent identical queries', async () => {
    clearWebSearchCaches()
    let calls = 0
    const produce = async () => {
      calls += 1
      await new Promise((r) => setTimeout(r, 20))
      return 'x'
    }
    const [a, b] = await Promise.all([cachedSearch('dup', 5, produce), cachedSearch('dup', 5, produce)])
    expect(a).toBe('x')
    expect(b).toBe('x')
    expect(calls).toBe(1)
  })
})
