/**
 * T7.3 本地状态 SQLite 层：pi-desktop-state.db。
 *
 * 与 sqlite-index（派生索引，可重建）分离的原因：本文件存的是**用户状态事实源**
 * （草稿、窗口几何、面板视图偏好），不可重建，损坏语义完全不同。
 *
 * 迁移纪律：
 * - `migration` 表记录已执行的迁移 id；所有 DDL 在单个事务内逐条执行——事务本身即幂等保证。
 * - 迁移只追加不改写：已发布的迁移语句永不修改，修正走新迁移。
 * - better-sqlite3 加载失败（native 未编译）时 getStateDb 返回 null，调用方降级，不崩主进程。
 */
import { createRequire } from 'module'
import { app } from 'electron'
import { join } from 'path'

let nativeRequire: ReturnType<typeof createRequire> | null = null
function requireNative<T = unknown>(id: string): T {
  if (!nativeRequire) nativeRequire = createRequire(import.meta.url)
  return nativeRequire(id) as T
}

export type StateStatement = {
  run: (...args: unknown[]) => { changes: number }
  all: (...args: unknown[]) => unknown[]
  get: (...args: unknown[]) => unknown
}
export type StateDatabase = {
  pragma: (s: string) => void
  exec: (s: string) => void
  prepare: (sql: string) => StateStatement
  close: () => void
}

type DatabaseCtor = new (path: string) => StateDatabase

let DatabaseCtorCache: DatabaseCtor | null = null
let loadFailed = false

function loadBetterSqlite(): DatabaseCtor | null {
  if (loadFailed) return null
  if (DatabaseCtorCache) return DatabaseCtorCache
  try {
    const pkg = requireNative<{ default?: unknown } & DatabaseCtor>('better-sqlite3')
    DatabaseCtorCache = (pkg.default || pkg) as DatabaseCtor
    return DatabaseCtorCache
  } catch (e) {
    loadFailed = true
    console.warn(
      '[state-db] better-sqlite3 unavailable; local state persistence degraded. Run: npx @electron/rebuild -f -w better-sqlite3',
      (e as Error).message,
    )
    return null
  }
}

/** 迁移清单：只追加。id 建议 `<seq>-<what>`，进表后永不复用。 */
const MIGRATIONS: readonly { id: string; statements: readonly string[] }[] = [
  {
    id: '0001-state',
    statements: [
      // 通用用户状态：name=命名空间（window-bounds / git-board / draft …），key 空间内唯一。
      // 草稿即 name='draft' 的普通行，不单独建表。
      `CREATE TABLE IF NOT EXISTS state (
        name TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (name, key)
      )`,
    ],
  },
]

/**
 * 执行未跑过的迁移。幂等性由两件事保证：migration 行存在即跳过；
 * 且本批全部语句在同一事务里——半途崩溃整批回滚，下次启动重新执行。
 */
export function migrateStateDatabase(db: StateDatabase): string[] {
  db.exec('CREATE TABLE IF NOT EXISTS migration (id TEXT PRIMARY KEY, time_completed INTEGER NOT NULL)')
  const applied = new Set(
    (db.prepare('SELECT id FROM migration').all() as { id: string }[]).map((row) => row.id),
  )
  const pending = MIGRATIONS.filter((m) => !applied.has(m.id))
  if (pending.length === 0) return []
  db.exec('BEGIN')
  try {
    const record = db.prepare('INSERT INTO migration (id, time_completed) VALUES (?, ?)')
    for (const m of pending) {
      for (const statement of m.statements) db.exec(statement)
      record.run(m.id, Date.now())
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return pending.map((m) => m.id)
}

/** 打开（并迁移）指定路径的状态库。供测试注入临时路径。 */
export function openStateDatabase(dbPath: string): StateDatabase | null {
  const Ctor = loadBetterSqlite()
  if (!Ctor) return null
  try {
    const db = new Ctor(dbPath)
    db.pragma('journal_mode = WAL')
    migrateStateDatabase(db)
    return db
  } catch (e) {
    console.warn('[state-db] open failed:', (e as Error).message)
    return null
  }
}

let singleton: StateDatabase | null | undefined

/** 主进程单例：userData/pi-desktop-state.db。失败返回 null（调用方降级）。 */
export function getStateDb(): StateDatabase | null {
  if (singleton !== undefined) return singleton
  try {
    singleton = openStateDatabase(join(app.getPath('userData'), 'pi-desktop-state.db'))
  } catch (e) {
    console.warn('[state-db] init failed:', (e as Error).message)
    singleton = null
  }
  return singleton
}

/** 测试专用：重置单例缓存（不关闭底层连接——测试用注入路径，不走单例）。 */
export function resetStateDbForTest(): void {
  singleton = undefined
}
