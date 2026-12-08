import type { ExtensionAPI, InlineExtension, ToolDefinition } from '@earendil-works/pi-coding-agent'
import { sendToMain } from './worker-transport.js'
import type { WorkerIncomingMessage } from './worker-port-types.js'

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean }
const pending = new Map<string, { resolve: (value: ToolResult) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>()
let sequence = 0

export async function handleKnowledgeToolResponse(message: WorkerIncomingMessage): Promise<void> {
  const key = String(message.callId || '')
  const entry = pending.get(key)
  if (!entry) return
  clearTimeout(entry.timer)
  pending.delete(key)
  entry.resolve(message.result as ToolResult)
}

function callMain(args: unknown, signal?: AbortSignal): Promise<ToolResult> {
  const callId = `knowledge-${process.pid}-${++sequence}`
  return new Promise((resolve, reject) => {
    // 写库是本地文件操作，给 60 秒足够；读列表更快但共用一个超时。
    const timer = setTimeout(() => {
      pending.delete(callId)
      reject(new Error('knowledge request timed out'))
    }, 60_000)
    pending.set(callId, { resolve, reject, timer })
    signal?.addEventListener('abort', () => {
      const entry = pending.get(callId)
      if (!entry) return
      clearTimeout(entry.timer)
      pending.delete(callId)
      reject(new Error('aborted'))
    }, { once: true })
    sendToMain({ type: 'knowledge-tool-request', callId, args })
  })
}

/**
 * `knowledge`：知识库的读写通道（项目库 + 全局库）。
 *
 * 用户说"整理到知识库 / 存入知识库 / 作为全局知识库"时直接调 save，
 * 不再写一份 md 丢在 .文档/AI产物/ 里。读和搜也走这里，
 * 需要引用哪条时先 list 定位再 read 拿正文。
 */
export const knowledgeToolsExtension: InlineExtension = {
  name: 'pi-desktop-knowledge-tools',
  hidden: true,
  factory: (api: ExtensionAPI) => {
    api.registerTool({
      name: 'knowledge',
      label: 'Knowledge base',
      description: 'Project and global knowledge base: save organized notes, search entries, read full content. When the user asks to organize something into the knowledge base (整理到知识库/存入知识库), call save with the full markdown as body — do NOT write a standalone md file instead. scope project follows the current project, scope global is shared across all projects; use global only when the user says 全局. list searches both libraries when scopes is omitted.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['save', 'list', 'read', 'copy', 'archive'] },
          scope: { type: 'string', enum: ['project', 'global'], description: 'Which library. Defaults to project for save/read/archive, both libraries for list.' },
          folderName: { type: 'string', description: 'Entry folder name, 1-80 chars. Required for save/read/archive/copy.' },
          body: { type: 'string', description: 'Full README markdown for save (tags/summary are stored separately, keep them out of the body).' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Search-only tags for save.' },
          summary: { type: 'string', description: 'One-line search summary for save.' },
          query: { type: 'string', description: 'Search keyword for list (matches name/tags/summary).' },
          toScope: { type: 'string', enum: ['project', 'global'], description: 'Copy destination for copy.' },
          archived: { type: 'boolean', description: 'For archive: true to archive, false to restore.' },
          overwrite: { type: 'boolean', description: 'For save: overwrite when the entry already exists. Default fails with already_exists.' },
        }, required: ['action'], additionalProperties: false,
      } as unknown as ToolDefinition['parameters'],
      async execute(_id, args, signal) {
        const result = await callMain(args, signal)
        if (result.isError) throw new Error(result.content.map((item) => item.text).join('\n'))
        return { content: result.content, details: {} }
      },
    })
  },
}
