import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 自动归档的规则测试。
 *
 * 这个功能最危险的地方不是「归错了」（能还原），而是把用户**正在用的**会话收走：
 * 置顶的、正在跑的、中断待恢复的。所以保护的用例比归档本身的用例还多。
 */
const dirs = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({
  app: { getPath: (name: string) => dirs.userData },
}))

import {
  AUTO_ARCHIVE_STALE_MS,
  isSessionKeyPinned,
  pickAutoArchiveTargets,
  pinKeyForMainPath,
  resetAutoArchiveStateForTests,
  sweepWorkspaceAutoArchive,
  syncPinnedSessionKeys,
  type AutoArchiveCandidate,
} from './session-auto-archive'
import { archivedSessionKeys, clearSessionArchiveCacheForTests, listSessionArchive } from './session-archive-store'
import { normalizeSessionFileKey } from '@shared/session-file-key'

beforeEach(async () => {
  dirs.userData = await mkdtemp(join(tmpdir(), 'pi-auto-archive-'))
  resetAutoArchiveStateForTests()
  clearSessionArchiveCacheForTests()
})

afterEach(async () => {
  await rm(dirs.userData, { recursive: true, force: true })
})

function candidate(file: string, ageDays: number, title = ''): AutoArchiveCandidate {
  return { sessionFile: file, activityAt: Date.now() - ageDays * 24 * 3600_000, title }
}

describe('pinKeyForMainPath', () => {
  it('matches the renderer key format for forward-slash and Windows paths', () => {
    const posix = '/home/u/.pi/sessions/a.jsonl'
    expect(pinKeyForMainPath(posix)).toBe(normalizeSessionFileKey(posix))
    const win = 'f:\\proj\\sessions\\a.jsonl'
    expect(pinKeyForMainPath(win)).toBe(normalizeSessionFileKey(win))
    const mixed = 'F:/proj\\sessions/a.jsonl'
    expect(pinKeyForMainPath(mixed)).toBe(normalizeSessionFileKey(mixed))
  })
})

describe('pickAutoArchiveTargets', () => {
  it('archives sessions idle for over a week', () => {
    const stale = candidate('/s/old.jsonl', 8)
    const fresh = candidate('/s/new.jsonl', 2)
    expect(pickAutoArchiveTargets([stale, fresh])).toEqual([stale])
  })

  it('uses the cutoff boundary: exactly 7 days is not stale yet', () => {
    const now = Date.now()
    const borderline: AutoArchiveCandidate = { sessionFile: '/s/b.jsonl', activityAt: now - AUTO_ARCHIVE_STALE_MS, title: '' }
    const justOver: AutoArchiveCandidate = { sessionFile: '/s/o.jsonl', activityAt: now - AUTO_ARCHIVE_STALE_MS - 1, title: '' }
    expect(pickAutoArchiveTargets([borderline, justOver], { now })).toEqual([justOver])
  })

  it('skips sessions without any activity timestamp instead of guessing', () => {
    const noTime: AutoArchiveCandidate = { sessionFile: '/s/empty.jsonl', activityAt: 0, title: '' }
    expect(pickAutoArchiveTargets([noTime])).toEqual([])
  })

  it('never archives pinned sessions', () => {
    const stale = candidate('F:/proj/sessions/pinned.jsonl', 30)
    syncPinnedSessionKeys([normalizeSessionFileKey(stale.sessionFile)])
    expect(isSessionKeyPinned(normalizeSessionFileKey(stale.sessionFile))).toBe(true)
    expect(pickAutoArchiveTargets([stale])).toEqual([])
  })

  it('skips live and interrupted sessions', () => {
    const live = candidate('/s/live.jsonl', 30)
    const interrupted = candidate('/s/interrupted.jsonl', 30)
    const targets = pickAutoArchiveTargets([live, interrupted], {
      isLive: (f) => f === live.sessionFile,
      isInterrupted: (f) => f === interrupted.sessionFile,
    })
    expect(targets).toEqual([])
  })

  it('skips already-archived sessions', () => {
    const stale = candidate('/s/archived.jsonl', 30)
    const targets = pickAutoArchiveTargets([stale], { alreadyArchived: () => true })
    expect(targets).toEqual([])
  })
})

describe('sweepWorkspaceAutoArchive', () => {
  it('writes stale candidates into the archive store', async () => {
    const ws = join(dirs.userData, 'proj')
    const file = join(ws, 'sessions', 'old.jsonl')
    await mkdir(join(ws, 'sessions'), { recursive: true })
    await writeFile(file, '{"type":"session"}\n')
    const archived = await sweepWorkspaceAutoArchive(ws, async () => [candidate(file, 10, '旧对话')], { force: true })
    expect(archived).toBe(1)
    expect(listSessionArchive()).toMatchObject([{ title: '旧对话', workspaceId: ws }])
    expect(archivedSessionKeys().size).toBe(1)
  })

  it('throttles repeat sweeps within the interval unless forced', async () => {
    const ws = join(dirs.userData, 'proj')
    const collect = vi.fn(async () => [candidate('/s/old.jsonl', 10)])
    const first = await sweepWorkspaceAutoArchive(ws, collect, { archive: () => ({ id: 'x' }) })
    expect(first).toBe(1)
    const second = await sweepWorkspaceAutoArchive(ws, collect)
    expect(second).toBe(-1)
    expect(collect).toHaveBeenCalledTimes(1)
    const forced = await sweepWorkspaceAutoArchive(ws, collect, { archive: () => null, force: true })
    expect(forced).toBe(0)
    expect(collect).toHaveBeenCalledTimes(2)
  })

  it('merges concurrent sweeps into one run', async () => {
    const ws = join(dirs.userData, 'proj')
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const collect = vi.fn(async () => {
      await gate
      return [] as AutoArchiveCandidate[]
    })
    const a = sweepWorkspaceAutoArchive(ws, collect, { force: true })
    const b = sweepWorkspaceAutoArchive(ws, collect, { force: true })
    release()
    await Promise.all([a, b])
    expect(collect).toHaveBeenCalledTimes(1)
  })

  it('returns -1 for an empty workspace id instead of sweeping everything', async () => {
    expect(await sweepWorkspaceAutoArchive('', async () => [])).toBe(-1)
  })
})
