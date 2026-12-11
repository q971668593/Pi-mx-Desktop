// web_search / web_fetch host tools (pi Desktop host capability "web-search"). Registered by a
// hidden inline extension and kept OUT of the active tool set unless the capability is on for the
// session. Execution happens in Main (src/main/web-search/); the worker only forwards calls.
// Deliberately simpler than the browser tools: only two always-active tools, no deferral.

import type { ExtensionAPI, InlineExtension, ToolDefinition } from '@earendil-works/pi-coding-agent'
import type { WorkerIncomingMessage } from './worker-port-types.js'
import type { WorkerReply } from './worker-handler-types.js'
import { sendToMain } from './worker-transport.js'
import { WEB_SEARCH_TOOL_DEFS, WEB_SEARCH_TOOL_NAMES, leanSchema } from '@shared/web-search-tools'

export { WEB_SEARCH_TOOL_NAMES }
const CALL_TIMEOUT_MS = 90_000

let api: ExtensionAPI | null = null
let enabled = false
let seq = 0
const pending = new Map<string, { resolve: (r: ToolResultPayload) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()

type ToolResultPayload = { content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]; isError?: boolean }

function apply(): void {
  if (!api) return
  try {
    const current = api.getActiveTools()
    const rest = current.filter((n) => !WEB_SEARCH_TOOL_NAMES.includes(n))
    const next = enabled ? [...rest, ...WEB_SEARCH_TOOL_NAMES] : rest
    if (next.length === current.length && next.every((n, i) => n === current[i])) return
    api.setActiveTools(next)
  } catch {
    /* no session bound yet; session_start applies it */
  }
}

export function setWebSearchToolsEnabled(on: boolean): void {
  enabled = on
  apply()
}

function callMain(tool: string, args: unknown, signal?: AbortSignal): Promise<ToolResultPayload> {
  const callId = `ws-${process.pid}-${++seq}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(callId)
      sendToMain({ type: 'web-search-tool-cancel', callId })
      reject(new Error('web_search_timeout: the search service did not answer in time'))
    }, CALL_TIMEOUT_MS)
    pending.set(callId, { resolve, reject, timer })
    signal?.addEventListener('abort', () => {
      const p = pending.get(callId)
      if (!p) return
      clearTimeout(p.timer)
      pending.delete(callId)
      sendToMain({ type: 'web-search-tool-cancel', callId })
      reject(new Error('aborted'))
    })
    sendToMain({ type: 'web-search-tool-request', callId, tool, args })
  })
}

export async function handleWebSearchToolResponse(msg: WorkerIncomingMessage, _reply: WorkerReply): Promise<void> {
  const p = pending.get(String(msg.callId ?? ''))
  if (!p) return
  clearTimeout(p.timer)
  pending.delete(String(msg.callId))
  p.resolve((msg.result as ToolResultPayload) ?? { content: [{ type: 'text', text: 'web_search_error: empty result' }], isError: true })
}

export const webSearchToolsExtension: InlineExtension = {
  name: 'pi-desktop-web-search-tools',
  hidden: true,
  factory: (pi: ExtensionAPI) => {
    api = pi
    for (const def of WEB_SEARCH_TOOL_DEFS) {
      pi.registerTool({
        name: def.name,
        label: def.label,
        description: def.description,
        parameters: leanSchema(def.parameters) as unknown as ToolDefinition['parameters'],
        defaultActive: false,
        async execute(_toolCallId, params, signal) {
          if (!enabled) throw new Error('web_search_off: web search is switched off for this conversation')
          const result = await callMain(def.name, params, signal)
          if (result.isError) throw new Error(result.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n'))
          return { content: result.content, details: {} }
        },
      })
    }
    pi.on('session_start', () => apply())
  },
}
