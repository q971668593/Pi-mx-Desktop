/**
 * T7.8 gitBoard 视图状态存储：localStorage → SQLite kv 迁移层。
 *
 * 迁移语义（幂等，可反复跑）：
 * - 同步读取热路径走内存 cache；未水合的 key 退回 localStorage（迁移前的事实源）。
 * - ensureGitBoardHydrated(key)：kv 有值 → 进 cache 并删 localStorage 键；
 *   kv 无值但 localStorage 有 → 写穿到 kv 并删 localStorage 键。之后该 key 只走 kv。
 * - 写路径双写到 cache + kv（localStorage 键在水合时已删除，不再回写——单一事实源）。
 */
import { ipcClient } from '@renderer/lib/ipc-client'

const KV_NAMESPACE = 'git-board'

const cache = new Map<string, string>()
const hydratedKeys = new Set<string>()
const hydratingKeys = new Map<string, Promise<boolean>>()

export function gitBoardStorageGet(key: string): string | null {
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function gitBoardStorageSet(key: string, value: string): void {
  cache.set(key, value)
  if (!hydratedKeys.has(key)) {
    // 尚未水合的 key 仍同步写 localStorage——万一水合请求在路上，旧事实源不能出现空洞。
    try {
      localStorage.setItem(key, value)
    } catch {
      /* storage is optional */
    }
  }
  void ipcClient.invoke('kv.set', { namespace: KV_NAMESPACE, key, value }).catch(() => undefined)
}

/**
 * 水合一个 key：返回 kv/迁移后的值是否与当前同步读到的不同（调用方据此 setState）。
 * 同一 key 并发调用合并为一个在途请求。
 */
export function ensureGitBoardHydrated(key: string): Promise<boolean> {
  if (hydratedKeys.has(key)) return Promise.resolve(false)
  const inflight = hydratingKeys.get(key)
  if (inflight) return inflight
  const task = (async () => {
    try {
      const result = (await ipcClient.invoke('kv.get', { namespace: KV_NAMESPACE, key })) as {
        ok?: boolean
        value?: unknown
      }
      let legacy: string | null = null
      try {
        legacy = localStorage.getItem(key)
      } catch {
        legacy = null
      }
      const kvValue = result?.ok && typeof result.value === 'string' ? result.value : null
      let changed = false
      if (kvValue !== null) {
        if (cache.get(key) !== kvValue) {
          cache.set(key, kvValue)
          changed = true
        }
      } else if (legacy !== null && cache.get(key) === undefined) {
        // 迁移：旧值写入 kv（写穿），cache 与同步读一致故无变化。
        // 审查修复：cache 已有值 = 用户在水合途中已写新值——写穿 legacy 会覆盖新值，跳过。
        void ipcClient.invoke('kv.set', { namespace: KV_NAMESPACE, key, value: legacy }).catch(() => undefined)
      }
      // 无论哪条路，legacy 键都退役——之后只有 kv 一个事实源
      try {
        localStorage.removeItem(key)
      } catch {
        /* ignore */
      }
      hydratedKeys.add(key)
      return changed
    } catch {
      return false
    } finally {
      hydratingKeys.delete(key)
    }
  })()
  hydratingKeys.set(key, task)
  return task
}

/** 测试用：清空 cache 与水合记录。 */
export function resetGitBoardStorageForTest(): void {
  cache.clear()
  hydratedKeys.clear()
  hydratingKeys.clear()
}
