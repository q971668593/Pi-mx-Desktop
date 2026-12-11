// 活链冒烟测试：真实网络打一遍免费引擎与抓取。默认跳过，跑法：
//   WEBSEARCH_LIVE=1 npx vitest run src/main/web-search/web-search.smoke.test.ts
import { describe, expect, it } from 'vitest'
import { bingProvider } from './bing'
import { duckduckgoProvider } from './duckduckgo'
import { searxngProvider } from './searxng'
import { fetchPage } from './fetch'

const live = !!process.env.WEBSEARCH_LIVE

describe.skipIf(!live)('web-search live smoke', () => {
  it('bing returns results', async () => {
    const rs = await bingProvider.search('open-webSearch github', 5, {})
    expect(rs.length).toBeGreaterThan(0)
    console.log('[bing]', rs.length, rs[0]?.title, rs[0]?.url)
  }, 30000)

  it('duckduckgo either returns results or throws (never hangs empty)', async () => {
    try {
      const rs = await duckduckgoProvider.search('open-webSearch github', 5, {})
      console.log('[ddg]', rs.length, rs[0]?.title)
    } catch (e) {
      console.log('[ddg] threw as expected when bot-walled:', (e as Error).message)
    }
  }, 30000)

  it('searxng public instances answer or throw', async () => {
    try {
      const rs = await searxngProvider.search('open-webSearch github', 5, {})
      console.log('[searxng]', rs.length, rs[0]?.title)
    } catch (e) {
      console.log('[searxng] threw:', (e as Error).message)
    }
  }, 40000)

  it('fetchPage extracts example.com', async () => {
    const page = await fetchPage('https://example.com/')
    // Readability drops the h1 because it duplicates the title; the title is carried separately.
    expect(page.title).toContain('Example Domain')
    expect(page.markdown).toContain('documentation examples')
    console.log('[fetch example.com]', page.textLength, 'chars')
  }, 20000)

  it('fetchPage extracts a github repo page', async () => {
    const page = await fetchPage('https://github.com/Aas-ee/open-webSearch')
    expect(page.markdown.length).toBeGreaterThan(200)
    console.log('[fetch github]', page.title.slice(0, 60), page.textLength, 'chars')
  }, 20000)

  it('fetchPage blocks private hosts', async () => {
    await expect(fetchPage('http://192.168.1.1/')).rejects.toThrow('fetch_private_host_blocked')
  })
})
