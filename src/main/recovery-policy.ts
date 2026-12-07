/**
 * Recovery policy —— 崩溃恢复的决策层（纯 TS，不 import electron，对齐 run-ledger.ts 的可测性）
 *
 * 职责：给定一次崩溃/失败的现场，决定「要不要自动恢复、怎么恢复、还是放弃」。
 *
 * 设计约束（来自批判性审查的硬性教训）：
 *  - 崩溃分随机性（OOM、被杀）与确定性（auth 失效、坏输入必崩）——对确定性崩溃无限重启
 *    比不重启更糟，必须短路放弃
 *  - 预算按 sessionFile 记账、时间窗滑动，避免「每次重启都清零」的假预算
 *  - 第一次必须立即恢复（用户在盯着屏幕等回复，此时退避是纯损失），后续才退避
 *    以撞开瞬时故障（模型服务抖动、系统资源紧张）
 */

export type RecoveryErrorClass =
  | 'unknown'
  | 'auth' // 401/403/key 失效——重启无用，必须重新授权
  | 'model-removed' // 模型被删且 fallback 也兜不住
  | 'payload' // 输入本身导致 API 400（含悬空 tool call 修复失败后的反复 400）
  | 'resource' // OOM/系统资源
  | 'crash' // 其他进程级崩溃

export type RecoveryAction =
  | { action: 'respawn-and-resume'; delayMs: number; reason: string }
  | { action: 'respawn-idle'; delayMs: number; reason: string }
  | { action: 'give-up'; reason: string; diagnosis: string }
  | { action: 'none'; reason: string }

export interface RecoveryAttempt {
  at: number
  errorClass: RecoveryErrorClass
}

export interface RecoveryBudgetState {
  attempts: RecoveryAttempt[]
}

export interface RecoveryPolicyOptions {
  now?: () => number
  /** 滑动窗口长度，默认 1 小时 */
  windowMs?: number
  /** 窗口内最多自动恢复次数，默认 3 */
  maxAttempts?: number
}

export interface DecideInput {
  /** 是否用户主动停止（stopping/abort/exit code 0）——是第一道防线 */
  userInitiated: boolean
  /** 会话是否有未收尾的 turn（jsonl 尾部是未回复的用户消息或悬空 tool call） */
  hasUnfinishedTurn: boolean
  /** 本次崩溃的错误分类 */
  errorClass: RecoveryErrorClass
  /** 原始错误文本（用于诊断文案） */
  errorText?: string
  /** 该会话的恢复历史 */
  budget: RecoveryBudgetState
}

const DEFAULT_WINDOW_MS = 60 * 60 * 1000
const DEFAULT_MAX_ATTEMPTS = 3
/** 确定性失败类别：命中即跳过预算直接 give-up */
const DETERMINISTIC: ReadonlySet<RecoveryErrorClass> = new Set(['auth', 'model-removed', 'payload'])

function backoffDelayMs(attemptIndex: number): number {
  // 第 1 次立即（attemptIndex 0 = 即将进行的第 1 次恢复）；后续 15s / 60s
  if (attemptIndex <= 0) return 0
  if (attemptIndex === 1) return 15_000
  return 60_000
}

/** 把窗口外的旧尝试清掉，返回裁剪后的预算状态（不修改入参） */
export function pruneBudget(
  budget: RecoveryBudgetState,
  opts?: RecoveryPolicyOptions,
): RecoveryBudgetState {
  const now = opts?.now?.() ?? Date.now()
  const windowMs = opts?.windowMs ?? DEFAULT_WINDOW_MS
  const cutoff = now - windowMs
  return { attempts: budget.attempts.filter((a) => a.at >= cutoff) }
}

/** 从原始错误文本粗分类。宁可是 unknown 也不可误杀——误判 auth/payload 会放弃本可恢复的会话 */
export function classifyRecoveryError(errorText: string | undefined | null): RecoveryErrorClass {
  if (!errorText) return 'unknown'
  const t = errorText.toLowerCase()
  // auth：明确鉴权失败信号
  if (
    /\b(401|403)\b/.test(t) ||
    t.includes('unauthorized') ||
    t.includes('invalid api key') ||
    t.includes('invalid_api_key') ||
    t.includes('authentication') ||
    t.includes('login expired') ||
    t.includes('token expired')
  ) {
    return 'auth'
  }
  // model-removed：模型不存在
  if (
    t.includes('model not found') ||
    t.includes('model_not_found') ||
    (t.includes('model') && t.includes('does not exist')) ||
    t.includes('no such model')
  ) {
    return 'model-removed'
  }
  // payload：输入/上下文本身被 API 拒绝
  if (
    /\b400\b/.test(t) ||
    t.includes('invalid request') ||
    t.includes('tool_use') && t.includes('tool_result') ||
    t.includes('dangling') ||
    t.includes('context length')
  ) {
    return 'payload'
  }
  if (t.includes('oom') || t.includes('out of memory') || t.includes('enomem') || t.includes('heap')) {
    return 'resource'
  }
  return 'unknown'
}

export function decideRecovery(input: DecideInput, opts?: RecoveryPolicyOptions): RecoveryAction {
  const now = opts?.now?.() ?? Date.now()
  const maxAttempts = opts?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS

  // 第一道防线：用户主动停止永不当崩溃
  if (input.userInitiated) {
    return { action: 'none', reason: 'user-initiated' }
  }

  // 第二道防线：确定性失败短路——重启无用，直接给诊断
  if (DETERMINISTIC.has(input.errorClass)) {
    const diagnosis =
      input.errorClass === 'auth'
        ? '这不是崩溃，是模型授权失效——重启进程没有用，请到设置页重新登录该模型的供应商后再试。'
        : input.errorClass === 'model-removed'
          ? '会话绑定的模型已不存在且没有可用的替代——请为该会话重新选择一个模型。'
          : '输入内容本身被模型 API 拒绝（可能是上下文损坏或超长）——自动重试会得到同样的结果，建议分叉会话或压缩上下文后再试。'
    return {
      action: 'give-up',
      reason: `deterministic-${input.errorClass}`,
      diagnosis,
    }
  }

  // 预算检查（滑动窗口）
  const pruned = pruneBudget(input.budget, opts)
  const usedAttempts = pruned.attempts.length
  if (usedAttempts >= maxAttempts) {
    return {
      action: 'give-up',
      reason: 'budget-exhausted',
      diagnosis: `这个会话在最近 1 小时内已经自动恢复失败了 ${usedAttempts} 次，继续自动重试大概率还是失败。已暂停自动恢复——你可以手动重试（会重置计数）、换个模型、或放弃这次恢复。`,
    }
  }

  const delayMs = backoffDelayMs(usedAttempts)
  const attemptNo = usedAttempts + 1

  // 有未收尾 turn：用户正在等结果，自动续跑
  if (input.hasUnfinishedTurn) {
    return {
      action: 'respawn-and-resume',
      delayMs,
      reason: `unfinished-turn-attempt-${attemptNo}`,
    }
  }
  // 无未收尾 turn：重开但不自动跑（避免重复执行已完成的工作）
  return {
    action: 'respawn-idle',
    delayMs,
    reason: `idle-respawn-attempt-${attemptNo}`,
  }
}

/** 记账：在预算里追加一次尝试（返回新状态，不改入参） */
export function recordAttempt(
  budget: RecoveryBudgetState,
  errorClass: RecoveryErrorClass,
  opts?: RecoveryPolicyOptions,
): RecoveryBudgetState {
  const now = opts?.now?.() ?? Date.now()
  const pruned = pruneBudget(budget, opts)
  return { attempts: [...pruned.attempts, { at: now, errorClass }] }
}

/** 手动重试时重置预算 */
export function resetBudget(): RecoveryBudgetState {
  return { attempts: [] }
}
