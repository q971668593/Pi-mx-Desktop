import { describe, expect, it } from 'vitest'
import {
  initialWriteBehindState,
  isWriteBehindClosed,
  MAX_RETRY_EXPONENT,
  selectPendingRows,
  transitionWriteBehind,
  type WriteBehindCommand,
  type WriteBehindEvent,
  type WriteBehindState,
} from './write-behind-machine'

const DELAY = 100

type V = { v: number }

function step<T>(state: WriteBehindState<T>, event: WriteBehindEvent<T>, delay = DELAY) {
  return transitionWriteBehind(state, event, delay)
}

function cmdTypes<T>(commands: readonly WriteBehindCommand<T>[]): string[] {
  return commands.map((c) => c.type)
}

describe('write-behind machine: scheduled lifecycle', () => {
  it('first set goes idle → scheduled with a timer for the delay', () => {
    const t = step(initialWriteBehindState<V>(), { type: 'set', key: 'a', value: { v: 1 } })
    expect(t.state).toMatchObject({ status: 'scheduled', attempt: 1, failures: 0 })
    expect(selectPendingRows(t.state).get('a')).toEqual({ v: 1 })
    expect(cmdTypes(t.commands)).toEqual(['start-timer'])
    expect((t.commands[0] as { delayMs: number }).delayMs).toBe(DELAY)
  })

  it('coalesces repeated sets of the same key — latest value wins, no extra timer', () => {
    let t = step(initialWriteBehindState<V>(), { type: 'set', key: 'a', value: { v: 1 } })
    t = { ...t, ...step(t.state, { type: 'set', key: 'a', value: { v: 2 } }) }
    expect(selectPendingRows(t.state).get('a')).toEqual({ v: 2 })
    expect(t.commands).toEqual([]) // 已有定时器在跑，不再起第二个
  })

  it('timer.fired flushes the whole pending batch in one write command', () => {
    let t = step(initialWriteBehindState<V>(), { type: 'set', key: 'a', value: { v: 1 } })
    t = { ...t, ...step(t.state, { type: 'set', key: 'b', value: { v: 2 } }) }
    const flushed = step(t.state, { type: 'timer.fired', attempt: 1 })
    expect(flushed.state).toMatchObject({ status: 'flushing', attempt: 2 })
    expect(cmdTypes(flushed.commands)).toEqual(['cancel-timer', 'write'])
    const write = flushed.commands[1] as Extract<WriteBehindCommand<V>, { type: 'write' }>
    expect([...write.batch.keys()].sort()).toEqual(['a', 'b'])
  })

  it('stale timer events (wrong attempt) are ignored — no double flush', () => {
    const t = step(initialWriteBehindState<V>(), { type: 'set', key: 'a', value: { v: 1 } })
    const stale = step(t.state, { type: 'timer.fired', attempt: 99 })
    expect(stale.state).toBe(t.state)
    expect(stale.commands).toEqual([])
  })

  it('drop of all pending rows cancels the timer and returns to idle', () => {
    const t = step(initialWriteBehindState<V>(), { type: 'set', key: 'a', value: { v: 1 } })
    const dropped = step(t.state, { type: 'drop', predicate: () => true })
    expect(dropped.state).toMatchObject({ status: 'idle' })
    expect(cmdTypes(dropped.commands)).toEqual(['cancel-timer'])
  })

  it('drop that removes nothing is a no-op (same state reference)', () => {
    const t = step(initialWriteBehindState<V>(), { type: 'set', key: 'a', value: { v: 1 } })
    const noop = step(t.state, { type: 'drop', predicate: () => false })
    expect(noop.state).toBe(t.state)
  })
})

describe('write-behind machine: flushing', () => {
  function inFlushing(): WriteBehindState<V> {
    const t = step(initialWriteBehindState<V>(), { type: 'set', key: 'a', value: { v: 1 } })
    return step(t.state, { type: 'timer.fired', attempt: 1 }).state
  }

  it('set during flush queues the row (queued wins over inFlight for the same key)', () => {
    const s = inFlushing()
    const t = step(s, { type: 'set', key: 'a', value: { v: 9 } })
    expect(t.state).toMatchObject({ status: 'flushing' })
    // 读穿透：挂起的行返回最新值
    expect(selectPendingRows(t.state).get('a')).toEqual({ v: 9 })
    expect(t.commands).toEqual([])
  })

  it('write.succeeded with empty queue goes back to idle', () => {
    const s = inFlushing()
    const t = step(s, { type: 'write.succeeded', attempt: 2 })
    expect(t.state).toMatchObject({ status: 'idle' })
    expect(t.commands).toEqual([])
  })

  it('write.succeeded with queued rows schedules the next round', () => {
    let s = inFlushing()
    s = step(s, { type: 'set', key: 'b', value: { v: 2 } }).state
    const t = step(s, { type: 'write.succeeded', attempt: 2 })
    expect(t.state).toMatchObject({ status: 'scheduled' })
    expect(selectPendingRows(t.state).get('b')).toEqual({ v: 2 })
    expect(cmdTypes(t.commands)).toEqual(['start-timer'])
  })

  it('write.failed reschedules the whole batch with exponential backoff and reports once', () => {
    const s = inFlushing()
    const t = step(s, { type: 'write.failed', attempt: 2, error: new Error('disk gone') })
    expect(t.state).toMatchObject({ status: 'scheduled', failures: 1 })
    expect(cmdTypes(t.commands)).toEqual(['start-timer', 'report-error'])
    const timer = t.commands[0] as { delayMs: number }
    // 第一次失败时 failures=0 → 2**0 = 基础延迟；指数从第二次失败开始生效（见下一条）
    expect(timer.delayMs).toBe(DELAY)
    // 已确认的行不丢：
    expect(selectPendingRows(t.state).get('a')).toEqual({ v: 1 })
  })

  it('backoff grows with consecutive failures and caps at 2^MAX_RETRY_EXPONENT', () => {
    let s = inFlushing()
    // 失败 1：当前 failures=0 → delay * 2**0 = DELAY（排程用 min(failures, 6)）
    let t = step(s, { type: 'write.failed', attempt: 2, error: new Error('x') })
    const first = t.commands[0] as { delayMs: number }
    expect(first.delayMs).toBe(DELAY) // 2**0
    // 模拟 timer 到期再 flush 再失败，failures 递增
    s = step(t.state, { type: 'timer.fired', attempt: 3 }).state
    t = step(s, { type: 'write.failed', attempt: 4, error: new Error('x') })
    const second = t.commands[0] as { delayMs: number }
    expect(second.delayMs).toBe(DELAY * 2) // failures=1 → 2**1
    // 封顶验证：把 failures 直接推到 MAX+5，排程延迟不超过 2^MAX
    const capped = step(
      { status: 'flushing', inFlight: new Map([['a', { v: 1 }]]), queued: new Map(), attempt: 5, failures: MAX_RETRY_EXPONENT + 5, closing: false } as WriteBehindState<V>,
      { type: 'write.failed', attempt: 5, error: new Error('x') },
    )
    expect((capped.commands[0] as { delayMs: number }).delayMs).toBe(DELAY * 2 ** MAX_RETRY_EXPONENT)
  })

  it('stale write results (wrong attempt) are ignored', () => {
    const s = inFlushing()
    const t = step(s, { type: 'write.succeeded', attempt: 99 })
    expect(t.state).toBe(s)
  })
})

describe('write-behind machine: closing', () => {
  it('close from idle goes straight to closed', () => {
    const t = step(initialWriteBehindState<V>(), { type: 'close.requested' })
    expect(t.state).toMatchObject({ status: 'closed' })
  })

  it('close while scheduled flushes immediately with closing=true', () => {
    const s = step(initialWriteBehindState<V>(), { type: 'set', key: 'a', value: { v: 1 } }).state
    const t = step(s, { type: 'close.requested' })
    expect(t.state).toMatchObject({ status: 'flushing', closing: true })
    expect(cmdTypes(t.commands)).toEqual(['cancel-timer', 'write'])
    expect(isWriteBehindClosed(t.state)).toBe(true)
  })

  it('successful closing write settles into closed', () => {
    let s = step(initialWriteBehindState<V>(), { type: 'set', key: 'a', value: { v: 1 } }).state
    s = step(s, { type: 'close.requested' }).state
    const t = step(s, { type: 'write.succeeded', attempt: 2 })
    expect(t.state).toMatchObject({ status: 'closed' })
  })

  it('set after closing is rejected — acknowledged rows must not be silently dropped', () => {
    let s = step(initialWriteBehindState<V>(), { type: 'set', key: 'a', value: { v: 1 } }).state
    s = step(s, { type: 'close.requested' }).state
    const t = step(s, { type: 'set', key: 'b', value: { v: 2 } })
    expect(cmdTypes(t.commands)).toEqual(['reject-closed'])
  })

  it('failed closing write reports the error and closes — no retry after app exit', () => {
    let s = step(initialWriteBehindState<V>(), { type: 'set', key: 'a', value: { v: 1 } }).state
    s = step(s, { type: 'close.requested' }).state
    const t = step(s, { type: 'write.failed', attempt: 2, error: new Error('shutdown io') })
    expect(t.state).toMatchObject({ status: 'closed' })
    expect(cmdTypes(t.commands)).toEqual(['report-error'])
  })

  it('close during an open flush marks closing; new sets are rejected from then on', () => {
    let s = step(initialWriteBehindState<V>(), { type: 'set', key: 'a', value: { v: 1 } }).state
    s = step(s, { type: 'timer.fired', attempt: 1 }).state
    const closing = step(s, { type: 'close.requested' })
    expect(closing.state).toMatchObject({ status: 'flushing', closing: true })
    const rejected = step(closing.state, { type: 'set', key: 'b', value: { v: 2 } })
    expect(cmdTypes(rejected.commands)).toEqual(['reject-closed'])
  })
})

describe('write-behind machine: purity', () => {
  it('never mutates the input state (fresh maps, frozen shape)', () => {
    const s0 = step(initialWriteBehindState<V>(), { type: 'set', key: 'a', value: { v: 1 } }).state
    const before = JSON.stringify(selectPendingRows(s0))
    step(s0, { type: 'set', key: 'b', value: { v: 2 } })
    expect(JSON.stringify(selectPendingRows(s0))).toBe(before)
  })

  it('selectPendingRows is empty for idle and closed', () => {
    expect(selectPendingRows(initialWriteBehindState<V>()).size).toBe(0)
    expect(selectPendingRows({ status: 'closed' }).size).toBe(0)
  })

  it('drop during flush also strips rows from inFlight (no resurrection on retry)', () => {
    let s = step(initialWriteBehindState<V>(), { type: 'set', key: 'a', value: { v: 1 } }).state
    s = step(s, { type: 'timer.fired', attempt: 1 }).state
    s = step(s, { type: 'drop', predicate: () => true }).state
    // 此时 inFlight 被清空；写失败不应把 a 复活
    const t = step(s, { type: 'write.failed', attempt: 2, error: new Error('x') })
    expect(selectPendingRows(t.state).size).toBe(0)
  })
})
