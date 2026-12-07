import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import {
  defaultSessionDirFor,
  delegateOwnersForRunIds,
  indexedDelegateLanesForFile,
  listSessionsIncremental,
  resetIncrementalSessionListForTests,
} from './session-list-incremental'

let root: string
let agentDir: string
let userDataDir: string
const cwd = '/work/project'

const line = (entry: Record<string, unknown>) => JSON.stringify(entry) + '\n'
const header = (id: string, ts: string) => line({ type: 'session', version: 3, id, timestamp: ts, cwd })
const message = (role: string, text: string, ts: number) =>
  line({ type: 'message', id: `m${ts}`, parentId: null, timestamp: new Date(ts).toISOString(), message: { role, content: [{ type: 'text', text }], timestamp: ts } })

function sessionDir(): string {
  const dir = defaultSessionDirFor(cwd, agentDir)
  mkdirSync(dir, { recursive: true })
  return dir
}

const comparable = (rows: Array<Record<string, unknown>>) =>
  rows.map((r) => ({
    path: r.path,
    id: r.id,
    name: r.name,
    messageCount: r.messageCount,
    firstMessage: r.firstMessage,
    created: +(r.created as Date),
    modified: +(r.modified as Date),
  }))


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
      details: { kind: 'delegate', agent: 'researcher', runId, task: `task-${runId}`, status, ...extra },
    },
  })

beforeEach(() => {
  resetIncrementalSessionListForTests()
  root = mkdtempSync(join(tmpdir(), 'pi-session-list-'))
  agentDir = join(root, 'agent')
  userDataDir = join(root, 'userData')
  mkdirSync(userDataDir, { recursive: true })
})

afterEach(() => {
  resetIncrementalSessionListForTests()
  rmSync(root, { recursive: true, force: true })
})

describe('listSessionsIncremental', () => {
  it('matches SessionManager.list, then follows appends and renames incrementally', async () => {
    const dir = sessionDir()
    const a = join(dir, 'a.jsonl')
    const b = join(dir, 'b.jsonl')
    writeFileSync(a, header('a', '2026-01-01T00:00:00.000Z') + message('user', 'first A', 1000) + message('assistant', 'ok', 2000))
    writeFileSync(b, header('b', '2026-01-02T00:00:00.000Z') + message('user', 'first B', 5000))
    writeFileSync(join(dir, 'broken.jsonl'), line({ type: 'message' }))

    const expectSame = async () => {
      const mine = await listSessionsIncremental(cwd, { agentDir, userDataDir })
      const ref = await SessionManager.list(cwd, dir)
      expect(comparable(mine as never)).toEqual(comparable(ref as never))
    }
    await expectSame()

    // Grow A past B (append-only path) and rename it.
    appendFileSync(a, message('user', 'more', 9000) + line({ type: 'session_info', id: 'n1', timestamp: new Date(9001).toISOString(), name: 'Renamed' }))
    await expectSame()
    const rows = await listSessionsIncremental(cwd, { agentDir, userDataDir })
    expect(rows?.[0]).toMatchObject({ id: 'a', name: 'Renamed', messageCount: 3, firstMessage: 'first A' })

    // A deleted file disappears.
    rmSync(b)
    await expectSame()
  })

  it('leaves a trailing partial line for the next call and survives a cold restart from the persisted cache', async () => {
    const dir = sessionDir()
    const a = join(dir, 'a.jsonl')
    const partial = message('user', 'late', 4000)
    writeFileSync(a, header('a', '2026-01-01T00:00:00.000Z') + message('user', 'hello', 1000) + partial.slice(0, 20))
    expect((await listSessionsIncremental(cwd, { agentDir, userDataDir }))?.[0].messageCount).toBe(1)

    appendFileSync(a, partial.slice(20))
    expect((await listSessionsIncremental(cwd, { agentDir, userDataDir }))?.[0]).toMatchObject({ messageCount: 2 })

    await new Promise((resolve) => setTimeout(resolve, 600)) // debounced cache write
    resetIncrementalSessionListForTests()
    const restored = await listSessionsIncremental(cwd, { agentDir, userDataDir })
    expect(restored?.[0]).toMatchObject({ id: 'a', messageCount: 2, firstMessage: 'hello' })
  })

  it('separates the user send time from the last activity time', async () => {
    const dir = sessionDir()
    const file = join(dir, 's.jsonl')
    writeFileSync(file, header('s', '2026-01-01T00:00:00.000Z') + message('user', 'hi', 1000) + message('assistant', 'long answer', 9000))

    // 侧栏显示/排序用 lastUserMessageTime；modified 仍是「最后活动」，两者不能混用
    const first = (await listSessionsIncremental(cwd, { agentDir, userDataDir }))![0]
    expect(first.lastUserMessageTime).toBe(1000)
    expect(+first.modified).toBe(9000)

    // 增量追加路径也要累加它：用户再发 → 两个都动；只有 AI 再回 → 只有 modified 动
    appendFileSync(file, message('user', 'again', 20000) + message('assistant', 'done', 30000))
    const second = (await listSessionsIncremental(cwd, { agentDir, userDataDir }))![0]
    expect(second.lastUserMessageTime).toBe(20000)
    expect(+second.modified).toBe(30000)
  })

  it('returns null when the project has no session dir (caller falls back to the SDK)', async () => {
    expect(await listSessionsIncremental('/no/such/project', { agentDir, userDataDir })).toBeNull()
  })
  it('tells forks (copied history) apart from child sessions that share the parentSession header', async () => {
    const dir = sessionDir()
    const parent = join(dir, 'parent.jsonl')
    const withParent = (id: string, ts: string) =>
      line({ type: 'session', version: 3, id, timestamp: ts, cwd, parentSession: parent })
    writeFileSync(parent, header('parent', '2026-01-01T00:00:00.000Z') + message('user', 'question', Date.parse('2026-01-01T00:00:01.000Z')))
    // A fork copies the source branch with its original (older) timestamps.
    writeFileSync(join(dir, 'fork.jsonl'), withParent('fork', '2026-01-03T00:00:00.000Z') + message('user', 'question', Date.parse('2026-01-01T00:00:01.000Z')))
    writeFileSync(join(dir, 'child.jsonl'), withParent('child', '2026-01-02T00:00:00.000Z') + message('user', 'subtask', Date.parse('2026-01-02T00:00:01.000Z')))

    const rows = (await listSessionsIncremental(cwd, { agentDir, userDataDir }))!
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]))
    expect(byId.fork).toMatchObject({ parentSessionPath: parent, forked: true })
    expect(byId.child).toMatchObject({ parentSessionPath: parent, forked: false })
    expect(byId.parent.forked).toBe(false)
  })
})

describe('delegate lane indexing', () => {
  it('merges dispatch and completion rows per runId', async () => {
    const dir = sessionDir()
    const file = join(dir, 's.jsonl')
    writeFileSync(
      file,
      header('s', '2026-01-01T00:00:00Z') +
        message('user', 'hi', 1000) +
        delegateRow('del_a', 'running', 2000) +
        delegateRow('del_b', 'running', 2100) +
        delegateRow('del_a', 'completed', 3000, { durationMs: 59000, file: '/tmp/del_a.out', preview: 'done' }),
    )
    await listSessionsIncremental(cwd, { userDataDir, agentDir })
    const lanes = await indexedDelegateLanesForFile(file, { userDataDir, refresh: false })
    expect(lanes).toHaveLength(2)
    const a = lanes.find((l) => l.runId === 'del_a')!
    expect(a.status).toBe('completed')
    expect(a.durationMs).toBe(59000)
    expect(a.file).toBe('/tmp/del_a.out')
    expect(a.startedAt).toBe(2000)
    expect(a.agent).toBe('researcher')
    const b = lanes.find((l) => l.runId === 'del_b')!
    expect(b.status).toBe('running')
    expect(b.durationMs).toBeUndefined()
  })

  it('picks up a dispatch written after the first index pass', async () => {
    const dir = sessionDir()
    const file = join(dir, 's.jsonl')
    writeFileSync(file, header('s', '2026-01-01T00:00:00Z') + message('user', 'hi', 1000))
    await listSessionsIncremental(cwd, { userDataDir, agentDir })
    expect(await indexedDelegateLanesForFile(file, { userDataDir, refresh: false })).toEqual([])
    // 父会话继续写：派出一个子代理。refresh 只读追加字节。
    appendFileSync(file, delegateRow('del_late', 'running', 5000))
    const lanes = await indexedDelegateLanesForFile(file, { userDataDir })
    expect(lanes.map((l) => l.runId)).toEqual(['del_late'])
  })

  it('reverse lookup maps runIds to their owning transcript', async () => {
    const dir = sessionDir()
    const fileA = join(dir, 'a.jsonl')
    const fileB = join(dir, 'b.jsonl')
    writeFileSync(fileA, header('a', '2026-01-01T00:00:00Z') + delegateRow('del_1', 'running', 1000))
    writeFileSync(fileB, header('b', '2026-01-01T00:00:01Z') + delegateRow('del_2', 'running', 1000))
    await listSessionsIncremental(cwd, { userDataDir, agentDir })
    const owners = delegateOwnersForRunIds(['del_1', 'del_2', 'del_unknown'], { userDataDir })
    expect(owners.del_1).toBe(fileA)
    expect(owners.del_2).toBe(fileB)
    expect(owners.del_unknown).toBeUndefined()
  })

  it('non-delegate tool results are ignored', async () => {
    const dir = sessionDir()
    const file = join(dir, 's.jsonl')
    writeFileSync(
      file,
      header('s', '2026-01-01T00:00:00Z') +
        line({ type: 'message', id: 'x', parentId: null, timestamp: '2026-01-01T00:00:01Z', message: { role: 'toolResult', toolName: 'bash', content: [], timestamp: 1000 } }),
    )
    await listSessionsIncremental(cwd, { userDataDir, agentDir })
    expect(await indexedDelegateLanesForFile(file, { userDataDir, refresh: false })).toEqual([])
  })
})
