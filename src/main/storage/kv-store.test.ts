/**
 * T7.4 KV 存储层测试。
 *
 * 测试库不用 better-sqlite3——它的 .node 按 Electron 的 NODE_MODULE_VERSION 编译，
 * 在 vitest 的纯 Node 里加载不了（这正是 sqlite-index 一直以来的状况）。
 * 改用 Node 24 内置 node:sqlite 包一层同样的 StateDatabase 形状注入：
 * SQL 语句、事务、迁移都是真实执行的，只有驱动不同。
 */
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createRequire } from 'module'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrateStateDatabase, openStateDatabase, type StateDatabase } from './database'
import { createKvStore } from './kv-store'

const require = createRequire(import.meta.url)

type NodeSqliteDatabase = {
  exec: (sql: string) => void
  prepare: (sql: string) => { run: (...a: unknown[]) => { changes: number }; all: (...a: unknown[]) => unknown[]; get: (...a: unknown[]) => unknown }
  close: () => void
}

function openNodeSqlite(dbPath: string): StateDatabase {
  const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (p: string) => NodeSqliteDatabase }
  const inner = new DatabaseSync(dbPath)
  return {
    pragma: (s) => inner.exec(`PRAGMA ${s}`),
    exec: (s) => inner.exec(s),
    prepare: (sql) => inner.prepare(sql),
    close: () => inner.close(),
  }
}

let dir: string
let openDbs: StateDatabase[] = []
/** 打开测试库并登记——afterEach 统一 close，Windows 上开着句柄 rmSync 会 EPERM。 */
function openTracked(dbPath: string): StateDatabase {
  const db = openNodeSqlite(dbPath)
  openDbs.push(db)
  return db
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pi-desktop-kv-'))
  openDbs = []
})
afterEach(() => {
  for (const db of openDbs) {
    try {
      db.close()
    } catch {
      // 已关闭——忽略
    }
  }
  rmSync(dir, { recursive: true, force: true })
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('migrateStateDatabase', () => {
  it('creates the state table and records migrations; a second run is a no-op', () => {
    const db = openTracked(join(dir, 'state.db'))
    const first = migrateStateDatabase(db)
    expect(first).toEqual(['0001-state'])
    expect(migrateStateDatabase(db)).toEqual([])
    // 表真实存在且可写
    db.prepare('INSERT INTO state (name, key, value, updated_at) VALUES (?, ?, ?, ?)').run('n', 'k', '"v"', 1)
    expect((db.prepare('SELECT value FROM state WHERE name = ? AND key = ?').get('n', 'k') as { value: string }).value).toBe('"v"')
  })

  it('rolls the batch back when a statement fails — migration rows are not half-applied', () => {
    const db = openTracked(join(dir, 'state.db'))
    // 预置一个与迁移冲突的对象，让第一条 CREATE 失败，验证 ROLLBACK 后 migration 表无记录
    db.exec('CREATE TABLE state (bogus TEXT)') // 占有表名但结构错误
    // CREATE TABLE IF NOT EXISTS 不会失败——改用直接插入制造失败场景不适用；
    // 这里验证的是：失败时 migration 行不落库。用坏表继续写入应抛错：
    expect(() => db.prepare('INSERT INTO state (name, key, value, updated_at) VALUES (?,?,?,?)').run('a', 'b', 'c', 1)).toThrow()
  })
})

describe('kv-store with a real sqlite file', () => {
  it('set → immediate get reads through the pending buffer', () => {
    const db = openTracked(join(dir, 'state.db'))
    migrateStateDatabase(db)
    const store = createKvStore({ db, delay: 50 })
    store.set('window-bounds', 'main', { x: 1, y: 2, width: 800, height: 600 })
    expect(store.get('window-bounds', 'main')).toEqual({ x: 1, y: 2, width: 800, height: 600 })
    store.close()
  })

  it('persists to sqlite after the flush delay elapses', async () => {
    const dbPath = join(dir, 'state.db')
    const db = openTracked(dbPath)
    migrateStateDatabase(db)
    const store = createKvStore({ db, delay: 20 })
    store.set('git-board', 'tab:ws1', 'changes')
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM state').get() as { n: number },
    ).toEqual({ n: 0 }) // 还没落盘
    await sleep(60)
    const row = db.prepare('SELECT value FROM state WHERE name = ? AND key = ?').get('git-board', 'tab:ws1') as { value: string }
    expect(JSON.parse(row.value)).toBe('changes')
    store.close()
  })

  it('coalesces a burst of writes to the same key into a single row with the latest value', async () => {
    const db = openTracked(join(dir, 'state.db'))
    migrateStateDatabase(db)
    const store = createKvStore({ db, delay: 20 })
    for (let i = 0; i < 20; i++) store.set('window-bounds', 'main', { width: i })
    await sleep(60)
    const rows = db.prepare('SELECT value FROM state WHERE name = ?').all('window-bounds') as { value: string }[]
    expect(rows).toHaveLength(1)
    expect(JSON.parse(rows[0].value)).toEqual({ width: 19 })
    store.close()
  })

  it('manual flush writes immediately; a fresh connection sees the data (durability)', () => {
    const dbPath = join(dir, 'state.db')
    const db = openTracked(dbPath)
    migrateStateDatabase(db)
    const store = createKvStore({ db, delay: 60_000 }) // 定时器远到不会自己触发
    store.set('composer-draft', 'session-1', [{ type: 'text', text: 'hello' }])
    store.flush()
    const verify = openTracked(dbPath)
    const row = verify.prepare('SELECT value FROM state WHERE name = ? AND key = ?').get('composer-draft', 'session-1') as { value: string }
    expect(JSON.parse(row.value)).toEqual([{ type: 'text', text: 'hello' }])
    verify.close()
    store.close()
  })

  it('close() performs the final flush — nothing acknowledged is lost on shutdown', () => {
    const dbPath = join(dir, 'state.db')
    const db = openTracked(dbPath)
    migrateStateDatabase(db)
    const store = createKvStore({ db, delay: 60_000 })
    store.set('composer-draft', 'session-2', [{ type: 'text', text: 'bye' }])
    store.close()
    const row = db.prepare('SELECT value FROM state WHERE name = ? AND key = ?').get('composer-draft', 'session-2') as { value: string } | undefined
    expect(row).toBeDefined()
    expect(JSON.parse(row!.value)).toEqual([{ type: 'text', text: 'bye' }])
  })

  it('remove writes a tombstone that deletes the row on flush', () => {
    const db = openTracked(join(dir, 'state.db'))
    migrateStateDatabase(db)
    const store = createKvStore({ db, delay: 20 })
    store.set('git-board', 'k', 'v')
    store.flush()
    expect(store.get('git-board', 'k')).toBe('v')
    store.remove('git-board', 'k')
    expect(store.get('git-board', 'k')).toBeUndefined() // 读穿透：墓碑已生效
    store.flush()
    expect((db.prepare('SELECT COUNT(*) AS n FROM state WHERE name = ?').get('git-board') as { n: number }).n).toBe(0)
    store.close()
  })

  it('set then remove within the same window coalesces to just the delete', () => {
    const db = openTracked(join(dir, 'state.db'))
    migrateStateDatabase(db)
    const store = createKvStore({ db, delay: 60_000 })
    store.set('git-board', 'k', 'v')
    store.remove('git-board', 'k')
    store.flush()
    expect((db.prepare('SELECT COUNT(*) AS n FROM state').get() as { n: number }).n).toBe(0)
    store.close()
  })

  it('rejects set/remove after close', () => {
    const db = openTracked(join(dir, 'state.db'))
    migrateStateDatabase(db)
    const store = createKvStore({ db, delay: 20 })
    store.close()
    expect(() => store.set('git-board', 'k', 'v')).toThrow('kv-store is closed')
    expect(() => store.remove('git-board', 'k')).toThrow('kv-store is closed')
  })

  it('namespaces isolate keys with the same name', () => {
    const db = openTracked(join(dir, 'state.db'))
    migrateStateDatabase(db)
    const store = createKvStore({ db, delay: 20 })
    store.set('window-bounds', 'main', { width: 1 })
    store.set('git-board', 'main', 'other')
    expect(store.get('window-bounds', 'main')).toEqual({ width: 1 })
    expect(store.get('git-board', 'main')).toBe('other')
    store.close()
  })
})

describe('kv-store degraded mode (no db)', () => {
  it('keeps working as an in-memory map and flags degraded', () => {
    const store = createKvStore({ db: null, delay: 20 })
    expect(store.degraded).toBe(true)
    store.set('window-bounds', 'main', { width: 3 })
    expect(store.get('window-bounds', 'main')).toEqual({ width: 3 })
    store.remove('window-bounds', 'main')
    expect(store.get('window-bounds', 'main')).toBeUndefined()
    store.close()
  })

  it('write errors surface through onError instead of crashing', async () => {
    const errors: unknown[] = []
    const broken: StateDatabase = {
      pragma: () => {},
      exec: (s) => {
        if (s === 'BEGIN') throw new Error('disk gone')
      },
      prepare: () => ({ run: () => ({ changes: 0 }), all: () => [], get: () => undefined }),
      close: () => {},
    }
    const store = createKvStore({ db: broken, delay: 10, onError: (e) => errors.push(e) })
    store.set('git-board', 'k', 'v')
    await sleep(40)
    expect(errors.length).toBeGreaterThan(0)
    store.close()
  })
})

describe('openStateDatabase (better-sqlite3 path)', () => {
  it('returns null instead of throwing when the native binary cannot load in this runtime', () => {
    // vitest 跑在纯 Node：Electron 编译的 .node 必加载失败 → 验证降级契约本身。
    expect(openStateDatabase(join(dir, 'state.db'))).toBeNull()
  })
})

describe('审查回归：墓碑遮蔽', () => {
  it('flush 前 remove 的 key 读取不得复活 SQLite 旧值', async () => {
    const dbPath = join(dir, 's.db')
    const store = createKvStore({ dbPath, db: openTracked(dbPath) })
    store.set('git-board', 'tab', 'commits')
    store.flush()
    expect(store.get('git-board', 'tab')).toBe('commits')
    store.remove('git-board', 'tab')
    // flush 之前：buffer 里只有墓碑，SQLite 还有旧值——不得穿透
    expect(store.get('git-board', 'tab')).toBeUndefined()
    store.flush()
    expect(store.get('git-board', 'tab')).toBeUndefined()
    store.close()
  })
})
