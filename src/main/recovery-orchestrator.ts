/**
 * Recovery orchestrator —— worker 崩溃后的决策执行中枢（主进程侧）
 *
 * 职责链（每一环都有审查报告背书的设计依据）：
 *  1. 错误分类：从 slot 的 stderrTail 提取崩溃前最后的错误文本，区分随机性/确定性失败
 *  2. 尾部快判：直接读会话 jsonl 尾部，粗判有没有「用户在等结果」的未收尾 turn
 *  3. 决策：recovery-policy.decideRecovery（预算滑动窗口持久化——持久化是关键，
 *     否则「整个 app 崩溃循环」会绕过预算无限重启）
 *  4. 执行：respawn（走 manager 的 lifecycleChain 串行化）+ 视决策发 recoverTurn
 *  5. 通知：给渲染层发 ipc:session-recovery 状态（开始/续跑成功/放弃+诊断）
 *
 * 竞态设计（审查报告 P2 的修法）：
 *  - 恢复全流程在 manager.lifecycleChain 内执行，与用户手动 ensure 天然互斥
 *  - recoverTurn 到达 worker 后，worker 侧有 isStreaming/agentTurnActive 防御 +
 *    精确尾部诊断兜底（用户抢先发的消息已完成则 no-op），双保险
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync, openSync, readSync, closeSync, fstatSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  classifyRecoveryError,
  decideRecovery,
  recordAttempt,
  type RecoveryAction,
  type RecoveryBudgetState,
  type RecoveryErrorClass,
} from './recovery-policy'

export interface RecoveryNotice {
  sessionFile: string
  phase: 'started' | 'respawned' | 'resume-triggered' | 'resume-failed' | 'giveup' | 'respawn-idle'
  reason?: string
  diagnosis?: string
  delayMs?: number
  attempt?: number
}

export interface RecoveryDeps {
  now?: () => number
  /** 预算持久化文件（userData 下） */
  budgetFilePath: string
  /** 重新拉起该会话的 worker（manager.ensureSessionWorker 的绑定版） */
  respawnWorker: (sessionFile: string, cwd: string) => Promise<boolean>
  /** 在已绑定的 worker 上触发续跑（slotRequest 'recoverTurn'） */
  triggerRecoverTurn: (sessionFile: string) => Promise<{ resumed: boolean; error?: string }>
  /** 通知渲染层 */
  notify: (notice: RecoveryNotice) => void
}

interface BudgetFile {
  version: 1
  sessions: Record<string, RecoveryBudgetState>
}

function loadBudgets(filePath: string): BudgetFile {
  if (!existsSync(filePath)) return { version: 1, sessions: {} }
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as BudgetFile
    if (!raw || typeof raw !== 'object' || typeof raw.sessions !== 'object') {
      return { version: 1, sessions: {} }
    }
    return raw
  } catch {
    return { version: 1, sessions: {} }
  }
}

function saveBudgets(filePath: string, file: BudgetFile): void {
  const tempPath = `${filePath}.tmp`
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(tempPath, JSON.stringify(file, null, 2), 'utf8')
    renameSync(tempPath, filePath)
  } catch {
    try {
      if (existsSync(tempPath)) unlinkSync(tempPath)
    } catch {
      /* ignore */
    }
  }
}

export function readRecoveryBudget(filePath: string, sessionFile: string): RecoveryBudgetState {
  return loadBudgets(filePath).sessions[sessionFile] ?? { attempts: [] }
}

export function writeRecoveryBudget(filePath: string, sessionFile: string, state: RecoveryBudgetState): void {
  const file = loadBudgets(filePath)
  if (state.attempts.length === 0) {
    delete file.sessions[sessionFile]
  } else {
    file.sessions[sessionFile] = state
  }
  saveBudgets(filePath, file)
}

/** 手动重试/成功后重置该会话的预算 */
export function clearRecoveryBudget(filePath: string, sessionFile: string): void {
  writeRecoveryBudget(filePath, sessionFile, { attempts: [] })
}

/**
 * 从 stderr 尾部提取最有信息量的错误行做分类。
 * 优先级：含 error/fatal/401/403/400 等信号的行 > 最后一行。
 */
export function extractErrorText(stderrTail: string[] | undefined): string | undefined {
  if (!stderrTail || stderrTail.length === 0) return undefined
  const signalRe = /error|fatal|unauthorized|401|403|400|oom|heap|exception|unhandled|econnrefused|etimedout/i
  for (let i = stderrTail.length - 1; i >= 0; i--) {
    if (signalRe.test(stderrTail[i])) return stderrTail[i]
  }
  return stderrTail[stderrTail.length - 1]
}

/**
 * 粗判会话 jsonl 尾部是否有未收尾的 turn。只读尾部 64KB，够装下最后几条消息。
 * 判不准没关系——worker 侧 recoverTurn 会精确诊断后兜底（settled 则 no-op）。
 * 这里的目标只是「用户在等结果」时别误判成 idle 而不管。
 */
export function quickTailUnfinished(sessionFile: string): boolean {
  try {
    if (!sessionFile || !existsSync(sessionFile)) return false
    const fd = openSync(sessionFile, 'r')
    try {
      const size = fstatSync(fd).size
      const readSize = Math.min(size, 64 * 1024)
      const buf = Buffer.alloc(readSize)
      readSync(fd, buf, 0, readSize, size - readSize)
      const text = buf.toString('utf8')
      const lines = text.split('\n').filter((l) => l.trim())
      // 从尾往前找最后一条 type==='message' 的条目
      for (let i = lines.length - 1; i >= 0; i--) {
        let entry: { type?: string; message?: { role?: string; content?: unknown } }
        try {
          entry = JSON.parse(lines[i])
        } catch {
          continue // 尾部可能正好切在半行 json 上
        }
        if (entry?.type !== 'message' || !entry.message) continue
        const role = entry.message.role
        if (role === 'user' || role === 'toolResult') return true
        if (role === 'assistant') {
          const content = Array.isArray(entry.message.content) ? entry.message.content : []
          const hasToolCall = content.some(
            (c) => c && typeof c === 'object' && (c as { type?: string }).type === 'toolCall',
          )
          // assistant 尾部还带 toolCall → 工具结果没写进来，turn 没收尾
          return hasToolCall
        }
        return false
      }
      return false
    } finally {
      closeSync(fd)
    }
  } catch {
    return false
  }
}

export interface CrashContext {
  sessionFile: string
  cwd: string
  exitCode: number
  stderrTail?: string[]
}

export interface CrashPlan {
  action: RecoveryAction
  errorClass: RecoveryErrorClass
  errorText?: string
  unfinishedTurn: boolean
}

/** 纯决策：给崩溃现场出恢复方案（同时记账——决策一旦做出，这次崩溃就必须计预算） */
export function planCrashRecovery(
  ctx: CrashContext,
  budgetFilePath: string,
  opts?: { now?: () => number; maxAttempts?: number },
): CrashPlan {
  const errorText = extractErrorText(ctx.stderrTail)
  const errorClass = classifyRecoveryError(errorText)
  const unfinishedTurn = quickTailUnfinished(ctx.sessionFile)
  const budget = readRecoveryBudget(budgetFilePath, ctx.sessionFile)
  const action = decideRecovery(
    {
      userInitiated: false, // 调用方保证已排除 stopping/exit 0
      hasUnfinishedTurn: unfinishedTurn,
      errorClass,
      errorText,
      budget,
    },
    opts,
  )
  // respawn 类决策才记账；give-up/none 不消耗（deterministic 短路本来就没打算试）
  if (action.action === 'respawn-and-resume' || action.action === 'respawn-idle') {
    writeRecoveryBudget(budgetFilePath, ctx.sessionFile, recordAttempt(budget, errorClass, opts))
  }
  return { action, errorClass, errorText, unfinishedTurn }
}

/**
 * 执行恢复方案。注意：不要放进 manager.lifecycleChain 里 await——退避最长 60s，
 * 会堵死整条生命周期链（影响其他会话的 ensure）。正确姿势：调用方 fire-and-forget；
 * 竞态防线由「respawn 走 manager 公开的 ensureSessionWorker（内部进 lifecycleChain 串行）」
 * 加「worker 侧 isStreaming 防御 + 精确尾部诊断兜底」双保险构成。
 */
export async function executeCrashRecoveryPlan(
  ctx: CrashContext,
  plan: CrashPlan,
  deps: RecoveryDeps,
): Promise<void> {
  const { action } = plan

  if (action.action === 'none') return

  if (action.action === 'give-up') {
    deps.notify({
      sessionFile: ctx.sessionFile,
      phase: 'giveup',
      reason: action.reason,
      diagnosis: action.diagnosis,
    })
    return
  }

  const delayMs = action.delayMs
  deps.notify({
    sessionFile: ctx.sessionFile,
    phase: 'started',
    reason: action.reason,
    delayMs,
  })

  if (delayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, delayMs))
  }

  const ok = await deps.respawnWorker(ctx.sessionFile, ctx.cwd)
  if (!ok) {
    deps.notify({
      sessionFile: ctx.sessionFile,
      phase: 'resume-failed',
      reason: 'respawn-failed',
      diagnosis: 'worker 重启失败——下次打开这个会话时会再次尝试恢复。',
    })
    return
  }
  deps.notify({ sessionFile: ctx.sessionFile, phase: 'respawned' })

  if (action.action === 'respawn-idle') {
    deps.notify({ sessionFile: ctx.sessionFile, phase: 'respawn-idle' })
    return
  }

  // respawn-and-resume
  const result = await deps.triggerRecoverTurn(ctx.sessionFile)
  if (result.resumed) {
    deps.notify({ sessionFile: ctx.sessionFile, phase: 'resume-triggered' })
  } else if (result.error === 'already-running') {
    // 用户抢先手动发了消息或会话其实活着——这正是防御设计兜底的场景，静默即可
    deps.notify({ sessionFile: ctx.sessionFile, phase: 'resume-triggered', reason: 'already-covered' })
  } else {
    deps.notify({
      sessionFile: ctx.sessionFile,
      phase: 'resume-failed',
      reason: result.error ?? 'unknown',
      diagnosis:
        '自动续跑没有成功。对话记录完整保留——打开会话后可以看到中断的位置，手动发一条消息即可继续。',
    })
  }
}
