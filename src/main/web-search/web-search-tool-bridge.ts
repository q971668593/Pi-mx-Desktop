// Main-side executor for the web_search / web_fetch host tools. The worker forwards calls
// as `web-search-tool-request`; answers go back as `web-search-tool-response` with the same
// callId, mirroring browser-tool-bridge.ts.

import { chainSearch } from './chain'
import { fetchPage } from './fetch'
import { cachedFetch, cachedSearch } from './cache'
import { readWebSearchSettings } from './config'

type ToolContent = { type: 'text'; text: string }
type ToolResult = { content: ToolContent[]; isError?: boolean }
type Post = (msg: unknown) => void

const inflight = new Map<string, AbortController>()

function textResult(text: string, isError = false): ToolResult {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) }
}

function normalizeQuery(query: string): string {
  return query.trim().replace(/\s+/g, ' ').toLowerCase()
}

function formatResults(results: { title: string; url: string; description: string; source: string; date?: string }[], engine: string): string {
  const lines = results.map((r, i) => {
    const date = r.date ? ` (${r.date.slice(0, 10)})` : ''
    return `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.description}${date}`
  })
  return `Search results (engine: ${engine}):\n\n${lines.join('\n\n')}`
}

async function runSearch(args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query) return textResult('web_search_error: missing query', true)
  const settings = readWebSearchSettings()
  const count = typeof args.count === 'number' ? Math.min(Math.max(Math.round(args.count), 1), 10) : settings.defaultCount
  const normalized = normalizeQuery(query)

  const produce = async () => {
    const chain = await chainSearch(query, count, signal)
    return formatResults(chain.results, chain.engine)
  }
  try {
    const text = settings.cacheEnabled ? await cachedSearch(normalized, count, produce) : await produce()
    return textResult(text)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return textResult(
      `web_search_error: every engine failed. ${message}\n` +
        'Tip: open Settings → Web search to test each engine or add a paid key (DeepSeek/Exa/Tavily/Brave).',
      true,
    )
  }
}

const FETCH_CHUNK_LIMIT = 20000
const FETCH_CHUNK_DEFAULT = 20000

async function runFetch(args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
  const url = typeof args.url === 'string' ? args.url.trim() : ''
  if (!url) return textResult('web_fetch_error: missing url', true)
  const maxCharacters = typeof args.maxCharacters === 'number' ? Math.min(Math.max(Math.round(args.maxCharacters), 500), FETCH_CHUNK_LIMIT) : FETCH_CHUNK_DEFAULT
  const offset = typeof args.offset === 'number' && args.offset > 0 ? Math.floor(args.offset) : 0
  const settings = readWebSearchSettings()

  const produce = async () => {
    const page = await fetchPage(url, signal)
    return page
  }
  try {
    const page = settings.cacheEnabled ? await cachedFetch(url, produce) : await produce()
    const body = page.markdown.slice(offset, offset + maxCharacters)
    const remaining = page.markdown.length - (offset + body.length)
    const header = `# ${page.title || page.url}\nSource: ${page.url}\n\n`
    const footer =
      remaining > 0
        ? `\n\n[truncated: ${remaining} characters left; call web_fetch again with offset=${offset + body.length} to continue]`
        : ''
    if (!body && offset > 0) {
      return textResult(`web_fetch: offset ${offset} is beyond the end of the page (${page.markdown.length} characters).`, true)
    }
    return textResult(header + body + footer)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const hint = message.includes('js_rendered')
      ? '\nThe page looks JS-rendered or empty. Use the built-in browser tools to open it instead.'
      : ''
    return textResult(`web_fetch_error: ${message}${hint}`, true)
  }
}

export async function handleWebSearchToolRequest(data: Record<string, unknown>, post: Post): Promise<void> {
  const callId = String(data.callId ?? '')
  const tool = String(data.tool ?? '')
  const args = (data.args && typeof data.args === 'object' ? data.args : {}) as Record<string, unknown>
  if (!callId) return

  const settings = readWebSearchSettings()
  if (!settings.enabled) {
    post({ type: 'web-search-tool-response', callId, result: textResult('web_search_disabled: web search is switched off in Settings.', true) })
    return
  }

  const controller = new AbortController()
  inflight.set(callId, controller)
  try {
    let result: ToolResult
    if (tool === 'web_search') {
      result = await runSearch(args, controller.signal)
    } else if (tool === 'web_fetch') {
      result = await runFetch(args, controller.signal)
    } else {
      result = textResult(`web_search_error: unknown tool ${tool}`, true)
    }
    post({ type: 'web-search-tool-response', callId, result })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    post({ type: 'web-search-tool-response', callId, result: textResult(`web_search_error: ${message}`, true) })
  } finally {
    inflight.delete(callId)
  }
}

export function handleWebSearchToolCancel(data: Record<string, unknown>): void {
  const controller = inflight.get(String(data.callId ?? ''))
  controller?.abort()
}
