import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ tempDir: '' }))
vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'temp' ? mocks.tempDir : '/tmp'),
  },
}))

import {
  delegateLanesForSession,
  delegateWaitingCounts,
  parseDelegateActivity,
  probeDelegateRunStates,
} from './delegate-sessions'
import {
  defaultSessionDirFor,
  listSessionsIncremental,
  resetIncrementalSessionListForTests,
} from './session-list-incremental'

let root: string
let agentDir: string
let userDataDir: string
const cwd = '/work/project'

const line = (entry: Record<string, unknown>) => JSON.stringify(entry) + '\n'
const header = (id: string, ts: string) => line({ type: 'session', version: 3, id, timestamp: ts, cwd })
const delegateRow = (runId: string, status: string, ts: number, extra: Record<string, unknown> = {}) =>
  line({
    type: 'message',
    id: `d${ts}`,
    parentId: null,
    timestamp: new Date(ts).toISOString(),
    message: {
      role: 'toolResult',
      toolName: 'acp_delegate',
      content: [],
      timestamp: ts,
      details: { kind: 'delegate', agent: 'worker', runId, task: `task-${runId}`, status, ...extra },
    },
  })

function delegateDir(): string {
  const dir = join(mocks.tempDir, 'acp-delegate')
  mkdirSync(dir, { recursive: true })
  return dir
}

function fakeRun(runId: string, options: { out?: boolean; activity?: string; fresh?: boolean } = {}) {
  const dir = delegateDir()
  writeFileSync(join(dir, `${runId}.session.jsonl`), header('child', '2026-01-01T00:00:00Z'))
  writeFileSync(join(dir, `${runId}.activity`), options.activity ?? '[tool] read {"path":"x"}\n[done] read\n')
  if (options.out) writeFileSync(join(dir, `${runId}.out`), 'report')
  if (options.fresh === false) {
    const old = new Date(Date.now() - 60 * 60 * 1000)
    for (const suffix of ['.session.jsonl', '.activity']) {
      utimesSync(join(dir, `${runId}${suffix}`), old, old)
    }
  }
}

function writeParentTranscript(runIds: string[]): string {
  const dir = defaultSessionDirFor(cwd, agentDir)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'parent.jsonl')
  writeFileSync(
    file,
    header('p', '2026-01-01T00:00:00Z') + runIds.map((id, i) => delegateRow(id, 'running', 1000 + i * 100)).join(''),
  )
  return file
}

beforeEach(() => {
  resetIncrementalSessionListForTests()
  root = mkdtempSync(join(tmpdir(), 'pi-delegate-watch-'))
  agentDir = join(root, 'agent')
  userDataDir = join(root, 'userData')
  mocks.tempDir = join(root, 'temp')
  mkdirSync(userDataDir, { recursive: true })
  mkdirSync(mocks.tempDir, { recursive: true })
})

afterEach(() => {
  resetIncrementalSessionListForTests()
  rmSync(root, { recursive: true, force: true })
})

describe('parseDelegateActivity', () => {
  it('returns the most recent tool line from the tail', () => {
    fakeRun('del_x', { activity: '[tool] read {}\n[done] read\n[tool] bash {}\nsome assistant text\n' })
    expect(parseDelegateActivity('del_x')?.tool).toBe('bash')
  })

  it('prefers a [done] over plain chatter when it is the last tool line', () => {
    fakeRun('del_y', { activity: 'thinking out loud\n[done] write\nmore chatter\n' })
    expect(parseDelegateActivity('del_y')?.tool).toBe('write')
  })

  it('returns null when nothing exists', () => {
    expect(parseDelegateActivity('del_nope')).toBeNull()
  })
})

describe('probeDelegateRunStates', () => {
  it('completed wins over fresh activity', () => {
    fakeRun('del_c', { out: true })
    expect(probeDelegateRunStates(['del_c']).del_c).toBe('completed')
  })

  it('fresh activity without .out is running; ancient files are stale', () => {
    fakeRun('del_r')
    fakeRun('del_s', { fresh: false })
    const states = probeDelegateRunStates(['del_r', 'del_s'])
    expect(states.del_r).toBe('running')
    expect(states.del_s).toBe('stale')
  })
})

describe('delegateLanesForSession', () => {
  it('enriches indexed lanes with live probe state and activity', async () => {
    const parent = writeParentTranscript(['del_live', 'del_done'])
    fakeRun('del_live')
    fakeRun('del_done', { out: true })
    await listSessionsIncremental(cwd, { userDataDir, agentDir })
    const lanes = await delegateLanesForSession(parent, { userDataDir })
    expect(lanes).toHaveLength(2)
    const live = lanes.find((l) => l.runId === 'del_live')!
    expect(live.state).toBe('running')
    expect(live.activity?.tool).toBe('read')
    expect(live.sessionFile).toContain('del_live.session.jsonl')
    const done = lanes.find((l) => l.runId === 'del_done')!
    expect(done.state).toBe('completed')
    expect(done.activity).toBeUndefined()
  })

  it('marks a lane stale when the transcript says running but the files are dead', async () => {
    const parent = writeParentTranscript(['del_dead'])
    fakeRun('del_dead', { fresh: false })
    await listSessionsIncremental(cwd, { userDataDir, agentDir })
    const lanes = await delegateLanesForSession(parent, { userDataDir })
    expect(lanes[0].state).toBe('stale')
  })

  it('terminal transcript rows win over the probe', async () => {
    const dir = defaultSessionDirFor(cwd, agentDir)
    mkdirSync(dir, { recursive: true })
    const parent = join(dir, 'p.jsonl')
    writeFileSync(
      parent,
      header('p', '2026-01-01T00:00:00Z') +
        delegateRow('del_f', 'running', 1000) +
        delegateRow('del_f', 'failed', 2000, { durationMs: 5000 }),
    )
    // 文件还在动（比如 .out 没落但 activity 还在写）——transcript 的 failed 才是权威。
    fakeRun('del_f')
    await listSessionsIncremental(cwd, { userDataDir, agentDir })
    const lanes = await delegateLanesForSession(parent, { userDataDir })
    expect(lanes[0].state).toBe('failed')
    expect(lanes[0].durationMs).toBe(5000)
  })
})

describe('delegateWaitingCounts', () => {
  it('counts live delegates per owning session', async () => {
    const parent = writeParentTranscript(['del_w1', 'del_w2'])
    fakeRun('del_w1')
    fakeRun('del_w2')
    fakeRun('del_orphan') // 不属于任何已知会话——不计入
    await listSessionsIncremental(cwd, { userDataDir, agentDir })
    const counts = delegateWaitingCounts({ userDataDir })
    expect(counts[parent]).toBe(2)
    expect(Object.values(counts)).toEqual([2])
  })

  it('completed and stale delegates do not count as waiting', async () => {
    const parent = writeParentTranscript(['del_fin', 'del_old', 'del_act'])
    fakeRun('del_fin', { out: true })
    fakeRun('del_old', { fresh: false })
    fakeRun('del_act')
    await listSessionsIncremental(cwd, { userDataDir, agentDir })
    const counts = delegateWaitingCounts({ userDataDir })
    expect(counts[parent]).toBe(1)
  })

  it('ignores delegate files older than 24h entirely', async () => {
    const parent = writeParentTranscript(['del_ancient'])
    fakeRun('del_ancient', { fresh: false })
    // 超过 24h：连候选都算不上
    const veryOld = new Date(Date.now() - 48 * 60 * 60 * 1000)
    utimesSync(join(delegateDir(), 'del_ancient.session.jsonl'), veryOld, veryOld)
    await listSessionsIncremental(cwd, { userDataDir, agentDir })
    expect(delegateWaitingCounts({ userDataDir })).toEqual({})
  })
})

describe('delegateRoster（全局花名册）', () => {
  it('归属会话内的子代理带任务与归属信息，在跑的排前面', async () => {
    const { delegateRoster } = await import('./delegate-sessions')
    const parent = writeParentTranscript(['del_r1', 'del_r2'])
    fakeRun('del_r1')
    fakeRun('del_r2', { out: true })
    await listSessionsIncremental(cwd, { userDataDir, agentDir })
    const roster = await delegateRoster({ userDataDir, agentDir })
    const mine = roster.filter((e) => e.ownerSessionFile === parent)
    expect(mine).toHaveLength(2)
    const live = mine.find((e) => e.runId === 'del_r1')!
    expect(live.state).toBe('running')
    expect(live.task).toBe('task-del_r1')
    expect(live.agent).toBe('worker')
    expect(live.activity?.tool).toBe('read')
    // running 排第一
    expect(roster.findIndex((e) => e.runId === 'del_r1')).toBeLessThan(
      roster.findIndex((e) => e.runId === 'del_r2'),
    )
    const done = mine.find((e) => e.runId === 'del_r2')!
    expect(done.state).toBe('completed')
    expect(done.activity).toBeUndefined()
  })

  it('父 transcript 尚未落盘的 runId 也要列出来（归属为 null）', async () => {
    const { delegateRoster } = await import('./delegate-sessions')
    fakeRun('del_fresh') // 没有任何 transcript 记录它
    const roster = await delegateRoster({ userDataDir, agentDir })
    const found = roster.find((e) => e.runId === 'del_fresh')
    expect(found).toBeTruthy()
    expect(found!.state).toBe('running')
    expect(found!.ownerSessionFile).toBeNull()
  })

  it('归属扫描：不经过项目索引，直接从会话根目录近期 transcript 找回归属', async () => {
    const { delegateRoster } = await import('./delegate-sessions')
    // 写 transcript 但不调 listSessionsIncremental——模拟该工作区从未被索引过
    writeParentTranscript(['del_orphaned'])
    fakeRun('del_orphaned')
    const roster = await delegateRoster({ userDataDir, agentDir })
    const found = roster.find((e) => e.runId === 'del_orphaned')!
    expect(found.ownerSessionFile).toContain('parent.jsonl')
    expect(found.task).toBe('task-del_orphaned')
  })

  it('24h 以外的残骸不进花名册', async () => {
    const { delegateRoster } = await import('./delegate-sessions')
    fakeRun('del_ancient', { fresh: false })
    const veryOld = new Date(Date.now() - 48 * 60 * 60 * 1000)
    utimesSync(join(delegateDir(), 'del_ancient.session.jsonl'), veryOld, veryOld)
    const roster = await delegateRoster({ userDataDir, agentDir })
    expect(roster.find((e) => e.runId === 'del_ancient')).toBeUndefined()
  })
})
