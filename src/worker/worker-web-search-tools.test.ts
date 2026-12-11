import { beforeEach, describe, expect, it, vi } from 'vitest'

const sent: Record<string, unknown>[] = []
vi.mock('./worker-transport.js', () => ({ sendToMain: (m: Record<string, unknown>) => sent.push(m) }))

const mod = await import('./worker-web-search-tools')
const { handleWebSearchToolResponse, setWebSearchToolsEnabled, webSearchToolsExtension } = mod

type Tool = { name: string; exposure?: string; execute: (id: string, params: unknown, signal?: AbortSignal) => Promise<unknown> }

function fakePi(initial: string[]) {
  let active = [...initial]
  const byName = new Map<string, Tool>()
  const handlers: Record<string, (event?: unknown, ctx?: unknown) => void> = {}
  const setActiveTools = vi.fn((next: string[]) => (active = [...next]))
  const pi = {
    registerTool: (t: Tool) => byName.set(t.name, t),
    on: (name: string, fn: (event?: unknown, ctx?: unknown) => void) => (handlers[name] = fn),
    getActiveTools: () => active,
    getAllTools: () => [...byName.values()],
    setActiveTools,
  }
  return { pi, tool: (n: string) => byName.get(n)!, handlers, setActiveTools, active: () => active }
}

describe('worker web-search tools', () => {
  beforeEach(() => {
    sent.length = 0
  })

  it('registers both tools and adds them only when enabled', async () => {
    const f = fakePi(['read'])
    setWebSearchToolsEnabled(false)
    await (webSearchToolsExtension as { factory: (pi: unknown) => void }).factory(f.pi)
    expect(f.active()).toEqual(['read'])

    setWebSearchToolsEnabled(true)
    expect(f.active()).toEqual(['read', 'web_search', 'web_fetch'])

    setWebSearchToolsEnabled(false)
    expect(f.active()).toEqual(['read'])
    await expect(f.tool('web_search').execute('x', { query: 'q' })).rejects.toThrow('web_search_off')
  })

  it('execute sends a request to main and resolves with the response', async () => {
    const f = fakePi(['read'])
    setWebSearchToolsEnabled(true)
    await (webSearchToolsExtension as { factory: (pi: unknown) => void }).factory(f.pi)

    const promise = f.tool('web_search').execute('c1', { query: 'hello' })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ type: 'web-search-tool-request', tool: 'web_search' })
    const callId = sent[0].callId as string
    expect(typeof callId).toBe('string')

    void handleWebSearchToolResponse({ type: 'web-search-tool-response', callId, result: { content: [{ type: 'text', text: 'results here' }] } } as never, null as never)
    const result = (await promise) as { content: { type: string; text: string }[] }
    expect(result.content[0].text).toBe('results here')
  })

  it('execute rejects when main reports failure', async () => {
    const f = fakePi(['read'])
    setWebSearchToolsEnabled(true)
    await (webSearchToolsExtension as { factory: (pi: unknown) => void }).factory(f.pi)

    const promise = f.tool('web_fetch').execute('c2', { url: 'https://example.com' })
    const callId = sent[sent.length - 1].callId as string
    // 协议只携带 result；错误以 isError + 文本内容回传（与 browser tools 一致）。
    void handleWebSearchToolResponse({ type: 'web-search-tool-response', callId, result: { content: [{ type: 'text', text: 'fetch_no_content' }], isError: true } } as never, null as never)
    await expect(promise).rejects.toThrow('fetch_no_content')
  })

  it('execute sends web-search-tool-cancel when aborted', async () => {
    const f = fakePi(['read'])
    setWebSearchToolsEnabled(true)
    await (webSearchToolsExtension as { factory: (pi: unknown) => void }).factory(f.pi)

    const controller = new AbortController()
    const promise = f.tool('web_search').execute('c3', { query: 'q' }, controller.signal)
    const callId = sent[sent.length - 1].callId as string
    controller.abort()
    await expect(promise).rejects.toThrow()
    const cancel = sent.find((m) => m.type === 'web-search-tool-cancel')
    expect(cancel).toMatchObject({ callId })
  })
})
