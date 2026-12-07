// `!命令` 执行 shell 命令并把输出加进对话上下文；`!!命令` 执行但不进上下文。
// 语义与终端 pi 一致（移植自上游 pi-app v0.8.2 shell-exec.ts）。
import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'

export type ShellInput = { command: string; excludeFromContext: boolean }

/** 解析输入文本：`!cmd` / `!!cmd`，其余返回 null。 */
export function parseShellInput(text: string): ShellInput | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('!')) return null
  const excludeFromContext = trimmed.startsWith('!!')
  const command = trimmed.slice(excludeFromContext ? 2 : 1).trim()
  return command ? { command, excludeFromContext } : null
}

let seq = 0

function shellErrorText(error: string | undefined): string {
  // worker 回的业务错误码经 Error 包装后形如 "Error: BASH_BUSY"，用包含匹配而不是精确相等。
  if (error && error.includes('BASH_BUSY')) return i18n.t('composer:shell.busy')
  return error || i18n.t('composer:shell.failed')
}

/** pi 需要一个会话来记录命令；没有会话时给出提示。 */
export function canRunShellCommand(): boolean {
  if (useUIStore.getState().historySessionFile) return true
  toast.info(i18n.t('composer:shell.needSession'))
  return false
}

/** 在当前打开的会话里执行命令；返回 false 表示还没有会话。 */
export async function runShellCommand(input: ShellInput): Promise<boolean> {
  const store = useUIStore.getState()
  const sessionFile = store.historySessionFile
  if (!sessionFile) {
    toast.info(i18n.t('composer:shell.needSession'))
    return false
  }
  const id = `shell-${Date.now()}-${++seq}`
  store.appendTimeline({
    id,
    type: 'shell',
    text: input.command,
    toolPhase: 'start',
    shellExcluded: input.excludeFromContext,
    timestamp: Date.now(),
  })
  try {
    const res = await ipcClient.invoke('session.bash', {
      sessionFile,
      workspaceId: store.currentWorkspace ?? undefined,
      command: input.command,
      excludeFromContext: input.excludeFromContext,
    })
    if (!res?.ok) {
      useUIStore.getState().updateTimelineItem(id, { toolPhase: 'end', isError: true, toolOutput: shellErrorText(res?.error) })
      return true
    }
    const exitCode = typeof res.exitCode === 'number' ? res.exitCode : null
    const truncatedNote = res.truncated && res.fullOutputPath
      ? `\n\n${i18n.t('composer:shell.truncated', { path: res.fullOutputPath })}`
      : ''
    useUIStore.getState().updateTimelineItem(id, {
      toolPhase: 'end',
      toolOutput: String(res.output ?? '') + truncatedNote,
      shellExitCode: exitCode,
      shellCancelled: res.cancelled === true,
      isError: res.cancelled === true || (exitCode != null && exitCode !== 0),
    })
  } catch (e: unknown) {
    useUIStore.getState().updateTimelineItem(id, {
      toolPhase: 'end',
      isError: true,
      toolOutput: shellErrorText(e instanceof Error ? e.message : String(e)),
    })
  }
  return true
}

/** 中止当前会话里正在运行的 shell 命令。 */
export async function abortShellCommand(): Promise<void> {
  const store = useUIStore.getState()
  if (!store.historySessionFile) return
  await ipcClient
    .invoke('session.abortBash', { sessionFile: store.historySessionFile, workspaceId: store.currentWorkspace ?? undefined })
    .catch(() => undefined)
}
