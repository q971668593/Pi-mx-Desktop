import { invokeHandler } from './ipc/registry'

/**
 * worker 侧 `knowledge` 工具的主进程落地。
 * 复用面板已经在用的 knowledge IPC handlers（同一套校验 + 原子写 + 冲突规则），
 * projectRoot 缺省取 worker 会话的工作目录（= 当前项目）。
 */
export async function handleKnowledgeToolRequest(
  data: Record<string, unknown>,
  slot: { cwd: string },
  post: (message: Record<string, unknown>) => void,
): Promise<void> {
  const callId = typeof data.callId === 'string' ? data.callId : ''
  if (!callId) return
  const reply = (value: unknown, isError = false) => post({
    type: 'knowledge-tool-response', callId,
    result: { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }], ...(isError ? { isError: true } : {}) },
  })
  try {
    const args = data.args && typeof data.args === 'object' && !Array.isArray(data.args) ? data.args as Record<string, unknown> : {}
    const action = args.action
    const projectRoot = typeof args.projectRoot === 'string' && args.projectRoot ? args.projectRoot : slot.cwd
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

    if (action === 'list') {
      const scopes = Array.isArray(args.scopes)
        ? (args.scopes as unknown[]).filter((s) => s === 'project' || s === 'global')
        : undefined
      const result = await invokeHandler<{ ok: boolean }>('ipc:knowledge.list', {
        projectRoot, query: str(args.query), includeArchived: args.includeArchived === true,
        ...(scopes?.length ? { scopes } : {}),
      })
      return reply(result, !result.ok)
    }
    if (action === 'read') {
      const folderName = str(args.folderName)
      if (!folderName) return reply('read 需要 folderName', true)
      const result = await invokeHandler<{ ok: boolean }>('ipc:knowledge.read', {
        scope: args.scope === 'global' ? 'global' : 'project', projectRoot, folderName,
      })
      return reply(result, !result.ok)
    }
    if (action === 'save') {
      const folderName = str(args.folderName)?.trim()
      const body = str(args.body)
      if (!folderName) return reply('save 需要 folderName', true)
      if (!body) return reply('save 需要 body（README 全文）', true)
      const result = await invokeHandler<{ ok: boolean }>('ipc:knowledge.save', {
        scope: args.scope === 'global' ? 'global' : 'project', projectRoot, folderName, body,
        ...(Array.isArray(args.tags) ? { tags: args.tags } : {}),
        ...(str(args.summary) !== undefined ? { summary: str(args.summary) } : {}),
        conflict: args.overwrite === true ? 'overwrite' : 'fail',
      })
      return reply(result, !result.ok)
    }
    if (action === 'copy') {
      const folderName = str(args.folderName)
      const toScope = args.toScope === 'global' ? 'global' : args.toScope === 'project' ? 'project' : undefined
      if (!folderName || !toScope) return reply('copy 需要 folderName 和 toScope（project/global）', true)
      const result = await invokeHandler<{ ok: boolean }>('ipc:knowledge.copy', {
        from: {
          scope: args.scope === 'global' ? 'global' : 'project', projectRoot, folderName,
        },
        toScope, toProjectRoot: projectRoot,
        conflict: args.overwrite === true ? 'overwrite' : 'fail',
      })
      return reply(result, !result.ok)
    }
    if (action === 'archive') {
      const folderName = str(args.folderName)
      if (!folderName) return reply('archive 需要 folderName', true)
      const result = await invokeHandler<{ ok: boolean }>('ipc:knowledge.archive', {
        scope: args.scope === 'global' ? 'global' : 'project', projectRoot, folderName,
        archived: args.archived !== false,
      })
      return reply(result, !result.ok)
    }
    return reply('Unknown knowledge action（可用 save/list/read/copy/archive）', true)
  } catch (error) {
    reply(String((error as Error)?.message ?? error), true)
  }
}
