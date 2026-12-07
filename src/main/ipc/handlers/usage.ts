import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, normalize, sep } from 'node:path'
import type { UsageLogQuery } from '../../usage-types'
import { registerHandler, registerHandlerWithSchema } from '../registry'
import { usageSummarySchema } from '../schemas'
import { resolveActiveAgentDir } from '../../agent-dir'
import { sessionPreviewProcess } from '../../session-preview-process'

const DAY = 86_400_000

function expandHome(p: string): string {
  if (p === '~') return homedir()
  if (p.startsWith('~/') || p.startsWith('~\\')) return join(homedir(), p.slice(2))
  return p
}

/** pi 存放 `.jsonl` 会话的目录：`<agentDir>/sessions` 加上 settings.json 里可选的 `sessionDir`。 */
async function resolveAllowedSessionRoots(agentDir: string): Promise<string[]> {
  const roots = [join(agentDir, 'sessions')]
  try {
    const raw = await readFile(join(agentDir, 'settings.json'), 'utf8')
    const parsed = JSON.parse(raw) as { sessionDir?: unknown }
    if (typeof parsed.sessionDir === 'string' && parsed.sessionDir.trim()) {
      const p = expandHome(parsed.sessionDir.trim())
      roots.push(isAbsolute(p) ? p : join(agentDir, p))
    }
  } catch {
    /* optional */
  }
  return roots
}

function isInsideRoot(filePath: string, rootDir: string): boolean {
  const normFile = normalize(filePath)
  const normRoot = normalize(rootDir).replace(/[\\/]+$/, '')
  const prefix = normRoot + sep
  if (process.platform === 'win32') {
    return normFile.toLowerCase().startsWith(prefix.toLowerCase())
  }
  return normFile.startsWith(prefix)
}

/** 原文还原只允许读取会话根目录内的 `.jsonl`，防渲染层越权读任意文件。 */
async function assertAuthorizedUsageSessionFile(sessionFile: string, agentDir: string): Promise<void> {
  if (!sessionFile || !sessionFile.endsWith('.jsonl') || sessionFile.includes('\0')) {
    throw new Error('untrusted_session_file')
  }
  const roots = await resolveAllowedSessionRoots(agentDir)
  if (!roots.some((r) => isInsideRoot(sessionFile, r))) {
    throw new Error('untrusted_session_file')
  }
}

/**
 * 用量通道。TTFT/TPS 移植自上游 0.7.8+；上游用 `ipc:usage.logs` / `ipc:usage.requestDetail`
 * 两个独立通道，但 preload 白名单生成在 `packages/shared/ipc-channels.generated.ts`（并行开发禁改），
 * 因此这里在既有 `ipc:usage.summary` 通道上以 `op` 字段多路复用：
 *   不带 op            → 用量汇总（行为同旧版）
 *   op: 'logs'         → 多维筛选/排序/分页请求日志
 *   op: 'requestDetail'→ 单次请求原文还原（上下文 + 响应）
 */
export function registerUsageHandlers(): void {
  /** Settings → Usage: totals for the last `days` local days (today included; 0 = all time), or an explicit range. */
  registerHandlerWithSchema('ipc:usage.summary', usageSummarySchema, async (req) => {
    const r = (req ?? {}) as ({ days?: number; from?: number; to?: number } & { op?: string } & UsageLogQuery & {
      sessionFile?: string
      entryId?: string
    })
    const offsetMin = -new Date().getTimezoneOffset()
    const now = Date.now()
    // Local midnight after today.
    const end = Math.floor((now + offsetMin * 60_000) / DAY) * DAY + DAY - offsetMin * 60_000
    // days = 0: all time (the scan starts at the first recorded reply).
    const all = r.days === 0
    const days = Math.min(Math.max(1, Math.round(Number(r.days) || 7)), 366)
    const from = Number.isFinite(r.from) ? Number(r.from) : all ? 0 : end - days * DAY
    const to = Number.isFinite(r.to) ? Number(r.to) : end
    const agentDir = resolveActiveAgentDir()

    if (r.op === 'logs') {
      // 请求日志：模型/项目/API/状态筛选 + 搜索 + 排序 + 分页。
      return sessionPreviewProcess.usageLogs({
        agentDir,
        from,
        to,
        model: r.model,
        project: r.project,
        api: r.api,
        status: r.status,
        search: r.search,
        sortBy: r.sortBy,
        sortDir: r.sortDir,
        offset: r.offset,
        limit: r.limit,
      })
    }

    if (r.op === 'requestDetail') {
      const sessionFile = typeof r.sessionFile === 'string' ? r.sessionFile.trim() : ''
      const entryId = typeof r.entryId === 'string' ? r.entryId.trim() : ''
      if (!entryId) throw new Error('missing_entry_id')
      await assertAuthorizedUsageSessionFile(sessionFile, agentDir)
      return sessionPreviewProcess.usageRequestDetail({ sessionFile, entryId })
    }

    return sessionPreviewProcess.usageSummary({ agentDir, from, to, offsetMin })
  })
}
