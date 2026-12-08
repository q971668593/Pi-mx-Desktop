/**
 * write-behind IO 执行层（T7.3）：把纯转移机的命令接到定时器与 SQLite 写入上。
 * 移植自 opencode desktop/src/main/storage/write-behind.ts。
 *
 * 合并语义：一串写爆合并成一批；同 key 最新值赢——所以 resize 这类每帧重写的
 * 状态，最终每次 flush 只落一行，而不是每次变化一行。
 */
import {
  initialWriteBehindState,
  isWriteBehindClosed,
  selectPendingRows,
  transitionWriteBehind,
  type WriteBehindCommand,
  type WriteBehindEvent,
} from './write-behind-machine'

export function createWriteBehind<T>(input: {
  delay: number
  write: (batch: Map<string, T>) => void
  onError?: (cause: unknown) => void
}) {
  const current = { state: initialWriteBehindState<T>() }
  // 运行中的 flush 定时器，至多一个。
  const timers = new Set<ReturnType<typeof setTimeout>>()

  const dispatch = (event: WriteBehindEvent<T>) => {
    const next = transitionWriteBehind(current.state, event, input.delay)
    current.state = next.state
    next.commands.forEach(perform)
  }

  const perform = (command: WriteBehindCommand<T>) => {
    if (command.type === 'write') {
      dispatch(write(command.attempt, command.batch))
      return
    }
    if (command.type === 'report-error') {
      if (!input.onError) throw command.error
      input.onError(command.error)
      return
    }
    if (command.type === 'reject-closed') throw new Error('Write-behind buffer is closed')

    if (command.type === 'cancel-timer') {
      timers.forEach(clearTimeout)
      timers.clear()
      return
    }
    // start-timer：定时器至多一个——先清（同 attempt 重入与残留一并收掉）再起
    timers.forEach(clearTimeout)
    timers.clear()
    timers.add(setTimeout(() => dispatch({ type: 'timer.fired', attempt: command.attempt }), command.delayMs))
  }

  // 写入是存储层自己的 SQLite 事务；失败是转移机重试的结果，不是崩溃。
  const write = (attempt: number, batch: Map<string, T>): WriteBehindEvent<T> => {
    try {
      input.write(batch)
      return { type: 'write.succeeded', attempt }
    } catch (error) {
      return { type: 'write.failed', attempt, error }
    }
  }

  return {
    get: (key: string) => selectPendingRows(current.state).get(key),
    has: (key: string) => selectPendingRows(current.state).has(key),
    entries: () => selectPendingRows(current.state).values(),
    /** 关闭后拒绝新行，调用方永远不会确认一个不会发生的写。 */
    closed: () => isWriteBehindClosed(current.state),
    set: (key: string, value: T) => dispatch({ type: 'set', key, value }),
    drop: (predicate: (value: T) => boolean) => dispatch({ type: 'drop', predicate }),
    flush: () => dispatch({ type: 'flush.requested' }),
    close: () => dispatch({ type: 'close.requested' }),
  }
}
