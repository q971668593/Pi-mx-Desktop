// 终端 CLI 对等命令的 worker 侧实现（移植自上游 pi-app v0.8.2 worker-handlers-cli.ts）：
// `!`/`!!` shell 命令、会话导出、会话信息、导入、复制最后一条回复。
// 每条命令都作用在绑定到本 worker 的会话上。
// 第一期范围：runBash / abortBash / exportSession / sessionInfo / lastAssistantText / importSession。
// /share（Radius/Gist）与 /login 相关的 shareSession 留待第二期。
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, join, parse } from 'node:path'
import { errorMessage } from '@shared/error-message'
import type { WorkerIncomingMessage } from '../worker-port-types.js'
import type { WorkerReply } from '../worker-handler-types.js'
import { st } from '../worker-runtime.js'

/**
 * `!` 命令：执行 shell 命令并把输出写进会话上下文（或按 excludeFromContext 排除）。
 * 语义与终端 pi 完全一致：命令跑完或用户手动停止为止。
 */
export async function handleRunBash(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const session = st.session
  if (!session) {
    reply({ type: 'error', error: 'No session' })
    return
  }
  const command = String(msg.command ?? '').trim()
  if (!command) {
    reply({ type: 'error', error: 'Empty command' })
    return
  }
  if (session.isBashRunning) {
    reply({ type: 'error', error: 'BASH_BUSY' })
    return
  }
  try {
    const result = await session.executeBash(command, undefined, { excludeFromContext: msg.excludeFromContext === true })
    reply({
      type: 'runBash-done',
      output: result.output,
      exitCode: result.exitCode ?? null,
      cancelled: result.cancelled,
      truncated: result.truncated,
      fullOutputPath: result.fullOutputPath ?? null,
    })
  } catch (e: unknown) {
    reply({ type: 'error', error: errorMessage(e) })
  }
}

/** 中止正在运行的 `!` shell 命令。 */
export async function handleAbortBash(_msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  st.session?.abortBash()
  reply({ type: 'abortBash-done', ok: true })
}

/** `/export`：把当前会话导出为 HTML 或 JSONL 文件。 */
export async function handleExportSession(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const session = st.session
  if (!session) {
    reply({ type: 'error', error: 'No session' })
    return
  }
  const outputPath = String(msg.outputPath ?? '').trim()
  if (!outputPath) {
    reply({ type: 'error', error: 'Missing output path' })
    return
  }
  try {
    const path = msg.format === 'jsonl' ? session.exportToJsonl(outputPath) : await session.exportToHtml(outputPath)
    reply({ type: 'exportSession-done', path })
  } catch (e: unknown) {
    reply({ type: 'error', error: errorMessage(e) })
  }
}

/** `/session`：会话 id/路径/费用/轮数等统计信息。 */
export async function handleSessionInfo(_msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const session = st.session
  if (!session) {
    reply({ type: 'error', error: 'No session' })
    return
  }
  try {
    const stats = session.getSessionStats()
    const model = session.model
    const sessionManager = session.sessionManager as unknown as {
      getSessionName?: () => string | null
      getCwd?: () => string | null
    }
    reply({
      type: 'sessionInfo-done',
      info: {
        ...stats,
        name: sessionManager.getSessionName?.() ?? null,
        cwd: sessionManager.getCwd?.() ?? null,
        model: model ? `${model.provider}/${model.id}` : null,
        thinkingLevel: session.thinkingLevel ?? null,
      },
    })
  } catch (e: unknown) {
    reply({ type: 'error', error: errorMessage(e) })
  }
}

/** `/copy`：取最后一条助手回复的纯文本（渲染层写入剪贴板）。 */
export async function handleLastAssistantText(_msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  reply({ type: 'lastAssistantText-done', text: st.session?.getLastAssistantText() ?? '' })
}

/** 首行非空行是 pi 会话头（type: 'session'）才认为是会话文件。 */
function looksLikeSessionFile(file: string): boolean {
  try {
    const first = readFileSync(file, 'utf8').split(/\r?\n/).find((line) => line.trim())
    if (!first) return false
    const header = JSON.parse(first) as { type?: unknown }
    return header.type === 'session'
  } catch {
    return false
  }
}

/** `/import`：把 JSONL 会话复制进当前项目的会话目录（与终端 pi /import 的存放方式一致）。 */
export async function handleImportSession(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const session = st.session
  if (!session) {
    reply({ type: 'error', error: 'No session' })
    return
  }
  const inputPath = String(msg.inputPath ?? '').trim()
  if (!inputPath || !existsSync(inputPath)) {
    reply({ type: 'error', error: 'IMPORT_NOT_FOUND' })
    return
  }
  if (!looksLikeSessionFile(inputPath)) {
    reply({ type: 'error', error: 'IMPORT_NOT_SESSION' })
    return
  }
  try {
    const sessionDir = session.sessionManager.getSessionDir()
    mkdirSync(sessionDir, { recursive: true })
    let destination = join(sessionDir, basename(inputPath))
    // 同名冲突时追加序号，绝不覆盖已有会话
    if (destination.toLowerCase() !== inputPath.toLowerCase()) {
      const { name, ext } = parse(destination)
      let suffix = 1
      while (existsSync(destination)) destination = join(sessionDir, `${name}-${suffix++}${ext}`)
      copyFileSync(inputPath, destination)
    }
    reply({ type: 'importSession-done', sessionFile: destination })
  } catch (e: unknown) {
    reply({ type: 'error', error: errorMessage(e) })
  }
}
