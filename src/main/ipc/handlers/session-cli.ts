// 终端 CLI 对等命令的桌面端 IPC 入口（移植自上游 pi-app v0.8.2 session-cli.ts）。
// 第一期范围：`!`/`!!` shell 命令、/export、/session、/copy、/import。
// /share（Radius/Gist）、/reload、/changelog、/login 留作第二期。
import { BrowserWindow, app, dialog } from 'electron'
import { join } from 'node:path'
import { z } from 'zod'
import { errorMessage } from '@shared/error-message'
import { workerManager } from '../../worker-manager'
import { authorizeTrustedSessionFile } from '../../trusted-workspace'
import { registerHandler } from '../registry'

const sessionCliSchema = z.object({
  workspaceId: z.string().optional(),
  sessionFile: z.string().min(1),
})

const sessionBashSchema = sessionCliSchema.extend({
  command: z.string().min(1),
  excludeFromContext: z.boolean().optional(),
})

const sessionExportFileSchema = sessionCliSchema.extend({
  format: z.enum(['html', 'jsonl']),
})

/** 会话文件必须先通过受信工作区校验，防止渲染层任意指定文件路径。 */
async function authorized(req: { workspaceId?: string; sessionFile: string }): Promise<{ ok: true; sessionFile: string } | { ok: false; error: string }> {
  const result = await authorizeTrustedSessionFile(req.workspaceId, req.sessionFile)
  return result.ok ? { ok: true, sessionFile: result.sessionFile } : { ok: false, error: result.error }
}

function dialogWindow(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
}

/** 导出文件名时间戳：pi-session-20261201-1430.html */
function stamp(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
}

export function registerSessionCliHandlers(): void {
  // `!` / `!!` shell 命令：在会话所属 worker 里执行，结果（除 !! 外）进 AI 上下文。
  registerHandler('ipc:session.bash', async (req) => {
    const parsed = sessionBashSchema.safeParse(req)
    if (!parsed.success) return { ok: false, error: 'invalid_request' }
    const auth = await authorized(parsed.data)
    if (!auth.ok) return { ok: false, error: auth.error }
    try {
      const r = await workerManager.runCliCommand('runBash', {
        sessionFile: auth.sessionFile,
        command: parsed.data.command,
        excludeFromContext: parsed.data.excludeFromContext === true,
      })
      return {
        ok: true,
        output: String(r.output ?? ''),
        exitCode: typeof r.exitCode === 'number' ? r.exitCode : null,
        cancelled: r.cancelled === true,
        truncated: r.truncated === true,
        fullOutputPath: typeof r.fullOutputPath === 'string' ? r.fullOutputPath : null,
      }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  // 中止正在运行的 `!` shell 命令。
  registerHandler('ipc:session.abortBash', async (req) => {
    const parsed = sessionCliSchema.safeParse(req)
    if (!parsed.success) return { ok: false, error: 'invalid_request' }
    const auth = await authorized(parsed.data)
    if (!auth.ok) return { ok: false, error: auth.error }
    try {
      await workerManager.runCliCommand('abortBash', { sessionFile: auth.sessionFile })
      return { ok: true }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  // /export：先弹保存对话框，再让 worker 导出 HTML / JSONL。
  registerHandler('ipc:session.exportFile', async (req) => {
    const parsed = sessionExportFileSchema.safeParse(req)
    if (!parsed.success) return { ok: false, error: 'invalid_request' }
    const auth = await authorized(parsed.data)
    if (!auth.ok) return { ok: false, error: auth.error }
    const ext = parsed.data.format === 'jsonl' ? 'jsonl' : 'html'
    const win = dialogWindow()
    const opts = {
      title: '导出会话',
      defaultPath: join(app.getPath('downloads'), `pi-session-${stamp()}.${ext}`),
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    }
    const picked = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true }
    try {
      const r = await workerManager.runCliCommand('exportSession', {
        sessionFile: auth.sessionFile,
        format: parsed.data.format,
        outputPath: picked.filePath,
      })
      return { ok: true, path: String(r.path ?? picked.filePath) }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  // /session：会话 id/路径/费用/轮数等统计信息。
  registerHandler('ipc:session.info', async (req) => {
    const parsed = sessionCliSchema.safeParse(req)
    if (!parsed.success) return { ok: false, error: 'invalid_request' }
    const auth = await authorized(parsed.data)
    if (!auth.ok) return { ok: false, error: auth.error }
    try {
      const r = await workerManager.runCliCommand('sessionInfo', { sessionFile: auth.sessionFile })
      return { ok: true, info: r.info }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  // /copy：取最后一条助手回复纯文本（渲染层写剪贴板）。
  registerHandler('ipc:session.lastAssistantText', async (req) => {
    const parsed = sessionCliSchema.safeParse(req)
    if (!parsed.success) return { ok: false, error: 'invalid_request' }
    const auth = await authorized(parsed.data)
    if (!auth.ok) return { ok: false, error: auth.error }
    try {
      const r = await workerManager.runCliCommand('lastAssistantText', { sessionFile: auth.sessionFile })
      return { ok: true, text: String(r.text ?? '') }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  // /import：先弹打开对话框选 JSONL，再让 worker 复制进当前项目会话目录。
  registerHandler('ipc:session.importFile', async (req) => {
    const parsed = sessionCliSchema.safeParse(req)
    if (!parsed.success) return { ok: false, error: 'invalid_request' }
    const auth = await authorized(parsed.data)
    if (!auth.ok) return { ok: false, error: auth.error }
    const win = dialogWindow()
    const opts = {
      title: '导入会话',
      properties: ['openFile' as const],
      filters: [{ name: 'JSONL', extensions: ['jsonl'] }],
    }
    const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, cancelled: true }
    try {
      const r = await workerManager.runCliCommand('importSession', {
        sessionFile: auth.sessionFile,
        inputPath: picked.filePaths[0],
      })
      return { ok: true, sessionFile: String(r.sessionFile ?? '') }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })
}
