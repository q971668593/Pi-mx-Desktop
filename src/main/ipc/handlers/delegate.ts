import { app } from 'electron'
import { registerHandler, registerHandlerWithSchema } from '../registry'
import {
  delegateSessionFilesSchema,
  delegateSessionRunsSchema,
  delegateRosterSchema,
  delegateTaskReadSchema,
  delegateTaskSaveSchema,
} from '../schemas'
import {
  probeDelegateRunStates,
  resolveDelegateSessionFiles,
  delegateLanesForSession,
  delegateRoster,
} from '../../delegate-sessions'
import {
  archiveDelegateTasks,
  listDelegateTasks,
  readDelegateTask,
  saveDelegateTaskTemplate,
  type DelegateTaskArchive,
} from '../../delegate-tasks'

function userDataDir(): string {
  return app.getPath('userData')
}

/**
 * 子 Agent（acp_delegate）的会话文件解析与状态探活：
 * 工具结果只带 runId，渲染层拿不到宿主进程的 temp 目录，这里替它补上路径与真实状态。
 *
 * 花名册刷新时顺手把每个 run 的任务正文按内容哈希落盘（幂等）：
 * 同一份说明被再次派发时 replayed=true —— 这就是「复用固定写法」的可见信号。
 */
export function registerDelegateHandlers(): void {
  registerHandlerWithSchema('ipc:delegate.sessionFiles', delegateSessionFilesSchema, async (request) => ({
    files: resolveDelegateSessionFiles(request.runIds),
  }))

  registerHandlerWithSchema('ipc:delegate.runStates', delegateSessionFilesSchema, async (request) => ({
    states: probeDelegateRunStates(request.runIds),
  }))

  registerHandlerWithSchema('ipc:delegate.sessionRuns', delegateSessionRunsSchema, async (request) => ({
    runs: await delegateLanesForSession(request.sessionFile),
  }))

  registerHandlerWithSchema('ipc:delegate.roster', delegateRosterSchema, async () => {
    const entries = await delegateRoster()
    let archives: Record<string, DelegateTaskArchive> = {}
    try {
      archives = archiveDelegateTasks(
        entries.map((entry) => ({ runId: entry.runId, agent: entry.agent, task: entry.task })),
        { userDataDir: userDataDir() },
      )
    } catch {
      /* 归档失败不能拖垮花名册 */
    }
    return { entries, archives, generatedAt: Date.now() }
  })

  // ── 任务正文归档（吸收自 dsh-jailbreak-workflow：正文独立成文件，不靠转述）──
  registerHandler('ipc:delegate.taskList', async () => ({ tasks: listDelegateTasks({ userDataDir: userDataDir() }) }))

  registerHandlerWithSchema('ipc:delegate.taskRead', delegateTaskReadSchema, async (request) => ({
    text: readDelegateTask(request.id, { userDataDir: userDataDir() }),
  }))

  registerHandlerWithSchema('ipc:delegate.taskSave', delegateTaskSaveSchema, async (request) =>
    saveDelegateTaskTemplate(request.text, { userDataDir: userDataDir(), agent: request.agent }),
  )
}
