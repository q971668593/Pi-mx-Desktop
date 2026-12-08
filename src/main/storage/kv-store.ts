/**
 * T7.3 命名空间 KV 存储：state 表 + write-behind 合并写。
 *
 * 语义（照 opencode 的 WriteBehindStore）：
 * - set(key, value) 返回即确认——值在内存 buffer 里，最多 FLUSH_DELAY 后落盘；
 *   崩溃窗口内的丢失由 close() 的最终 flush 兜底（正常退出零丢失）。
 * - 读取穿透：先查 pending buffer（最新确认值），再查 SQLite。
 * - 删除用墓碑：value=null 的行合并进批量写时执行 DELETE。
 * - db 不可用（native 缺失）时整体降级为纯内存 KV——与迁移前 electron-store 失败/内存 Map 的行为等价，不崩主进程。
 */
import { openStateDatabase, type StateDatabase } from './database'
import { createWriteBehind } from './write-behind'

export const KV_FLUSH_DELAY = 100

/** name 命名空间白名单——IPC 层按此过滤，防渲染进程乱写。 */
export const KV_NAMESPACES = ['window-bounds', 'composer-draft', 'git-board'] as const
export type KvNamespace = (typeof KV_NAMESPACES)[number]

type PendingRow = { json: string | null }

/** buffer 内部联合键的分隔符。命名空间/key 都禁止含它（白名单命名空间不含；key 为路径/会话 id 不含）。 */
const KEY_SEPARATOR = '\x1f'

export type KvStore = {
  get: <T>(namespace: string, key: string) => T | undefined
  set: <T>(namespace: string, key: string, value: T) => void
  remove: (namespace: string, key: string) => void
  flush: () => void
  close: () => void
  /** 诊断用：是否降级为纯内存。 */
  readonly degraded: boolean
}

export function createKvStore(input: {
  dbPath?: string
  delay?: number
  onError?: (cause: unknown) => void
  /** 测试注入已打开的库。 */
  db?: StateDatabase | null
}): KvStore {
  const db = input.db !== undefined ? input.db : input.dbPath ? openStateDatabase(input.dbPath) : null
  const delay = input.delay ?? KV_FLUSH_DELAY
  const onError = input.onError ?? ((cause: unknown) => console.error('[kv-store] write failed:', cause))

  const writeBatch = (batch: Map<string, PendingRow>) => {
    if (!db) return // 降级模式：buffer 即全部存储，write 恒成功
    db.exec('BEGIN')
    try {
      const upsert = db.prepare(
        'INSERT INTO state (name, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(name, key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
      )
      const del = db.prepare('DELETE FROM state WHERE name = ? AND key = ?')
      const now = Date.now()
      for (const [compound, row] of batch) {
        const sep = compound.indexOf(KEY_SEPARATOR)
        const name = compound.slice(0, sep)
        const key = compound.slice(sep + 1)
        if (row.json === null) del.run(name, key)
        else upsert.run(name, key, row.json, now)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  const buffer = createWriteBehind<PendingRow>({ delay, write: writeBatch, onError })
  const compoundKey = (namespace: string, key: string) => `${namespace}${KEY_SEPARATOR}${key}`
  const unmarshal = <T>(json: string | null | undefined): T | undefined =>
    json === null || json === undefined ? undefined : (JSON.parse(json) as T)

  const get = <T>(namespace: string, key: string): T | undefined => {
    const pending = buffer.get(compoundKey(namespace, key))
    // 审查修复：墓碑（json=null）语义是「已删除」——穿透时必须遮蔽 SQLite 里的旧值，
    // 否则 flush 落盘前 remove 读取会复活已删数据。
    if (pending) return pending.json === null ? undefined : unmarshal<T>(pending.json)
    if (!db) return undefined
    const row = db.prepare('SELECT value FROM state WHERE name = ? AND key = ?').get(namespace, key) as
      | { value: string }
      | undefined
    return unmarshal<T>(row?.value)
  }

  return {
    get degraded() {
      return !db
    },
    get,
    set: <T>(namespace: string, key: string, value: T) => {
      if (buffer.closed()) throw new Error('kv-store is closed')
      buffer.set(compoundKey(namespace, key), { json: JSON.stringify(value) })
    },
    remove: (namespace: string, key: string) => {
      if (buffer.closed()) throw new Error('kv-store is closed')
      buffer.set(compoundKey(namespace, key), { json: null })
    },
    flush: () => buffer.flush(),
    close: () => buffer.close(),
  }
}
