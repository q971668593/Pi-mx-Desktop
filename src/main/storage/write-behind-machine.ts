/**
 * write-behind 纯转移机（T7.1，移植自 opencode desktop/src/main/storage/write-behind-machine.ts）。
 *
 * 纪律（doc/CONTEXT.md 进程边界 + AGENTS.md）：本文件不允许出现 electron / Date.now / fs /
 * setTimeout——时钟与 IO 由命令执行层（write-behind.ts）注入。
 *
 * 语义核心：
 * - 行在 `scheduled` 里等定时器，flush 时整批进 `flushing` 一次写；写失败整批回 `scheduled`
 *   并指数退避重试——已确认（调用方视角已"存上"）的行永远不会被丢出队列。
 * - 同 key 最新值赢：拖拽 resize 这类高频小写，最终只落一行。
 * - `attempt` 单调编号区分定时器/写批次，晚到的过期事件一律忽略（防上一轮定时器串台）。
 */

/** 写失败退避上限：2 ** 6 = 64 倍基础延迟。 */
export const MAX_RETRY_EXPONENT = 6

export type WriteBehindState<T> =
  | { readonly status: 'idle' }
  | {
      readonly status: 'scheduled'
      readonly pending: ReadonlyMap<string, T>
      readonly attempt: number
      /** 连续失败次数，用于指数退避。 */
      readonly failures: number
    }
  | {
      readonly status: 'flushing'
      readonly inFlight: ReadonlyMap<string, T>
      /** flush 期间新来的行；同 key 覆盖 inFlight。 */
      readonly queued: ReadonlyMap<string, T>
      readonly attempt: number
      readonly failures: number
      /** 本次写落定后关闭缓冲区。 */
      readonly closing: boolean
    }
  | { readonly status: 'closed' }

export type WriteBehindEvent<T> =
  | { readonly type: 'set'; readonly key: string; readonly value: T }
  | { readonly type: 'drop'; readonly predicate: (value: T) => boolean }
  | { readonly type: 'timer.fired'; readonly attempt: number }
  | { readonly type: 'flush.requested' }
  | { readonly type: 'close.requested' }
  | { readonly type: 'write.succeeded'; readonly attempt: number }
  | { readonly type: 'write.failed'; readonly attempt: number; readonly error: unknown }

export type WriteBehindCommand<T> =
  | { readonly type: 'start-timer'; readonly attempt: number; readonly delayMs: number }
  | { readonly type: 'cancel-timer' }
  | { readonly type: 'write'; readonly attempt: number; readonly batch: Map<string, T> }
  | { readonly type: 'report-error'; readonly error: unknown }
  | { readonly type: 'reject-closed' }

export type WriteBehindTransition<T> = {
  readonly state: WriteBehindState<T>
  readonly commands: readonly WriteBehindCommand<T>[]
}

const IDLE = Object.freeze({ status: 'idle' as const })
const CLOSED = Object.freeze({ status: 'closed' as const })
const EMPTY: ReadonlyMap<string, never> = new Map<string, never>()

export function initialWriteBehindState<T>(): WriteBehindState<T> {
  return IDLE
}

export function transitionWriteBehind<T>(
  state: WriteBehindState<T>,
  event: WriteBehindEvent<T>,
  delay: number,
): WriteBehindTransition<T> {
  if (state.status === 'closed')
    return event.type === 'set' ? unchanged(state, [{ type: 'reject-closed' }]) : unchanged(state)

  if (state.status === 'idle') {
    if (event.type === 'close.requested') return { state: CLOSED, commands: [] }
    if (event.type !== 'set') return unchanged(state)
    return {
      state: { status: 'scheduled', pending: new Map([[event.key, event.value]]), attempt: 1, failures: 0 },
      commands: [{ type: 'start-timer', attempt: 1, delayMs: delay }],
    }
  }

  if (state.status === 'scheduled') return scheduled(state, event)

  return flushing(state, event, delay)
}

function scheduled<T>(
  state: Extract<WriteBehindState<T>, { status: 'scheduled' }>,
  event: WriteBehindEvent<T>,
): WriteBehindTransition<T> {
  if (event.type === 'set')
    return { state: { ...state, pending: put(state.pending, event.key, event.value) }, commands: [] }

  if (event.type === 'drop') {
    const pending = without(state.pending, event.predicate)
    if (pending === state.pending) return unchanged(state)
    if (pending.size === 0) return { state: IDLE, commands: [{ type: 'cancel-timer' }] }
    return { state: { ...state, pending }, commands: [] }
  }

  // 过期定时器（上一轮 attempt 的）一律忽略。
  if (event.type === 'timer.fired' && event.attempt !== state.attempt) return unchanged(state)

  if (event.type === 'timer.fired' || event.type === 'flush.requested' || event.type === 'close.requested') {
    const attempt = state.attempt + 1
    return {
      state: {
        status: 'flushing',
        inFlight: state.pending,
        queued: EMPTY,
        attempt,
        failures: state.failures,
        closing: event.type === 'close.requested',
      },
      commands: [{ type: 'cancel-timer' }, { type: 'write', attempt, batch: new Map(state.pending) }],
    }
  }

  return unchanged(state)
}

function flushing<T>(
  state: Extract<WriteBehindState<T>, { status: 'flushing' }>,
  event: WriteBehindEvent<T>,
  delay: number,
): WriteBehindTransition<T> {
  if (event.type === 'set') {
    if (state.closing) return unchanged(state, [{ type: 'reject-closed' }])
    return { state: { ...state, queued: put(state.queued, event.key, event.value) }, commands: [] }
  }

  // 被清掉的行不能因为失败重试而复活。
  if (event.type === 'drop') {
    const inFlight = without(state.inFlight, event.predicate)
    const queued = without(state.queued, event.predicate)
    if (inFlight === state.inFlight && queued === state.queued) return unchanged(state)
    return { state: { ...state, inFlight, queued }, commands: [] }
  }

  if (event.type === 'close.requested')
    return state.closing ? unchanged(state) : { state: { ...state, closing: true }, commands: [] }

  if (event.type !== 'write.succeeded' && event.type !== 'write.failed') return unchanged(state)
  // 过期写结果（别的 attempt）一律忽略。
  if (event.attempt !== state.attempt) return unchanged(state)

  const attempt = state.attempt + 1

  if (event.type === 'write.succeeded') {
    if (state.closing) return { state: CLOSED, commands: [] }
    if (state.queued.size === 0) return { state: IDLE, commands: [] }
    return {
      state: { status: 'scheduled', pending: state.queued, attempt, failures: 0 },
      commands: [{ type: 'start-timer', attempt, delayMs: delay }],
    }
  }

  const report = { type: 'report-error', error: event.error } as const

  // 应用正在退出：没有"以后"可以重试，报错即终态。
  if (state.closing) return { state: CLOSED, commands: [report] }

  // 调用方视角这些行已经"存上"，失败就整批重排；写期间新来的行覆盖同 key。
  const pending = new Map([...state.inFlight, ...state.queued])
  if (pending.size === 0) return { state: IDLE, commands: [report] }

  // 先排重试再报错：report 抛出也不会留下无调度的行。
  return {
    state: { status: 'scheduled', pending, attempt, failures: state.failures + 1 },
    commands: [
      { type: 'start-timer', attempt, delayMs: delay * 2 ** Math.min(state.failures, MAX_RETRY_EXPONENT) },
      report,
    ],
  }
}

function put<T>(map: ReadonlyMap<string, T>, key: string, value: T): ReadonlyMap<string, T> {
  return new Map(map).set(key, value)
}

function without<T>(map: ReadonlyMap<string, T>, predicate: (value: T) => boolean): ReadonlyMap<string, T> {
  const kept = new Map([...map].filter(([, value]) => !predicate(value)))
  return kept.size === map.size ? map : kept
}

function unchanged<T>(
  state: WriteBehindState<T>,
  commands: readonly WriteBehindCommand<T>[] = [],
): WriteBehindTransition<T> {
  return { state, commands }
}

/** 关闭后拒绝新行：缓冲区已关闭，或将在最后一次写落定后关闭。 */
export function isWriteBehindClosed<T>(state: WriteBehindState<T>): boolean {
  return state.status === 'closed' || (state.status === 'flushing' && state.closing)
}

/** 尚未落盘的行（按 key）；写期间新来的行覆盖同 key 的在写行。 */
export function selectPendingRows<T>(state: WriteBehindState<T>): ReadonlyMap<string, T> {
  if (state.status === 'scheduled') return state.pending
  if (state.status === 'flushing')
    return state.queued.size === 0 ? state.inFlight : new Map([...state.inFlight, ...state.queued])
  return EMPTY
}
