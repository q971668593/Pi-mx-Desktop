import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ensureGitBoardHydrated,
  gitBoardStorageGet,
  gitBoardStorageSet,
  resetGitBoardStorageForTest,
} from './git-board-storage'

// mock ipcClient：内存 kv 模拟主进程行为
const fakeKv = new Map<string, string>()
vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: {
    invoke: vi.fn(async (channel: string, req: { namespace?: string; key?: string; value?: unknown }) => {
      if (channel === 'kv.get') return { ok: true, value: fakeKv.get(String(req.key)) ?? null }
      if (channel === 'kv.set') {
        fakeKv.set(String(req.key), String(req.value))
        return { ok: true }
      }
      if (channel === 'kv.delete') {
        fakeKv.delete(String(req.key))
        return { ok: true }
      }
      return { ok: false }
    }),
  },
}))

const KEY = 'pi-desktop:git-tab:/ws/demo'

beforeEach(() => {
  resetGitBoardStorageForTest()
  fakeKv.clear()
  localStorage.clear()
})

describe('git-board-storage migration layer', () => {
  it('pre-migration reads fall back to localStorage (legacy source of truth)', () => {
    localStorage.setItem(KEY, 'history')
    expect(gitBoardStorageGet(KEY)).toBe('history')
  })

  it('hydration migrates a legacy localStorage value into kv and removes the legacy key', async () => {
    localStorage.setItem(KEY, 'history')
    const changed = await ensureGitBoardHydrated(KEY)
    expect(changed).toBe(false) // 值没变——同步读到的本来就是它
    expect(fakeKv.get(KEY)).toBe('history')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('hydration prefers kv over localStorage and reports the change', async () => {
    localStorage.setItem(KEY, 'history')
    fakeKv.set(KEY, 'changes')
    const changed = await ensureGitBoardHydrated(KEY)
    expect(changed).toBe(true)
    expect(gitBoardStorageGet(KEY)).toBe('changes')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('hydration is idempotent — a second run is a no-op promise', async () => {
    fakeKv.set(KEY, 'changes')
    await ensureGitBoardHydrated(KEY)
    fakeKv.set(KEY, 'sneaky-overwrite') // kv 后续变化不再反向同步（kv 已是唯一事实源）
    const again = await ensureGitBoardHydrated(KEY)
    expect(again).toBe(false)
    expect(gitBoardStorageGet(KEY)).toBe('changes')
  })

  it('concurrent hydration calls for the same key share one inflight request', async () => {
    fakeKv.set(KEY, 'changes')
    const [a, b] = await Promise.all([ensureGitBoardHydrated(KEY), ensureGitBoardHydrated(KEY)])
    expect(a).toBe(true)
    expect(b).toBe(true)
  })

  it('writes go to cache + kv; the legacy key is not resurrected after hydration', async () => {
    fakeKv.set(KEY, 'changes')
    await ensureGitBoardHydrated(KEY)
    gitBoardStorageSet(KEY, 'advanced')
    expect(gitBoardStorageGet(KEY)).toBe('advanced')
    expect(localStorage.getItem(KEY)).toBeNull()
    // kv.set 是 fire-and-forget microtask
    await Promise.resolve()
    await Promise.resolve()
    expect(fakeKv.get(KEY)).toBe('advanced')
  })

  it('writes before hydration still land in localStorage — no hole in the legacy truth', () => {
    gitBoardStorageSet(KEY, 'advanced')
    expect(localStorage.getItem(KEY)).toBe('advanced')
  })
})
