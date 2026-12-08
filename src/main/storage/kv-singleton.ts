/**
 * 主进程 kv-store 单例 + 生命周期挂钩。
 * 与 config-store（electron-store）并存：electron-store 继续管低频设置，
 * 高频/大值状态（window-bounds、composer-draft、git-board）走这里。
 */
import { app } from 'electron'
import { join } from 'path'
import { createKvStore, type KvStore } from './kv-store'

let store: KvStore | null = null
let hookInstalled = false

export function getKvStore(): KvStore {
  if (!store) {
    store = createKvStore({ dbPath: join(app.getPath('userData'), 'pi-desktop-state.db') })
    if (store.degraded) console.warn('[kv-store] running degraded (in-memory only): sqlite unavailable')
  }
  if (!hookInstalled) {
    hookInstalled = true
    // 正常退出零丢失：close() 做最终 flush（含 closing 语义，新写被拒）。
    app.once('before-quit', () => {
      try {
        store?.close()
      } catch (e) {
        console.error('[kv-store] close flush failed:', e)
      }
    })
  }
  return store
}

/** 测试用：注入替身并重置生命周期状态。 */
export function setKvStoreForTest(replacement: KvStore | null): void {
  store = replacement
}
