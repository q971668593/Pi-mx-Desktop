import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { app } from 'electron'
import {
  delegateOwnersForRunIds,
  indexedDelegateLanesForFile,
  type IndexedDelegateLane,
} from './session-list-incremental'

/**
 * acp_delegate 子 Agent 的实况文件落在系统 temp 下的 `acp-delegate/`：
 * 每次派发是 `.out`（最终报告）、`.activity`（逐行工具活动）、`.session.jsonl`（完整子会话）。
 *
 * 渲染层只知道 runId（工具结果里的 details.runId），不知道该去哪找文件，
 * 所以这里由主进程按 runId 解析出真实存在的子会话文件；渲染层拿到路径后
 * 走 `session.prepare` + 只读预览，就能点进去看这个子 Agent 的思考和进度。
 *
 * 只接受安全字符的 runId 且只在本应用的 acp-delegate 目录里找：这是宿主进程写的位置，
 * 不能让渲染层借这个通道探任意路径是否存在。
 */
const TEMP_DIR_NAME = 'acp-delegate'
const RUN_ID_PATTERN = /^[A-Za-z0-9._-]{1,120}$/

function delegateDir(): string {
  try {
    return join(app.getPath('temp'), TEMP_DIR_NAME)
  } catch {
    return ''
  }
}

export function resolveDelegateSessionFiles(runIds: unknown[]): Record<string, string | null> {
  const dir = delegateDir()
  const result: Record<string, string | null> = {}
  if (!dir) {
    for (const runId of runIds) if (typeof runId === 'string') result[runId] = null
    return result
  }
  for (const runId of runIds) {
    if (typeof runId !== 'string') continue
    if (!RUN_ID_PATTERN.test(runId)) {
      result[runId] = null
      continue
    }
    const sessionFile = join(dir, `${runId}.session.jsonl`)
    result[runId] = existsSync(sessionFile) ? sessionFile : null
  }
  return result
}

export type DelegateProbedState = 'running' | 'completed' | 'stale'

const DEFAULT_DELEGATE_STALE_MS = 10 * 60 * 1000

function latestMtimeMs(paths: string[]): number {
  let latest = 0
  for (const file of paths) {
    try {
      const mtime = statSync(file).mtimeMs
      if (Number.isFinite(mtime) && mtime > latest) latest = mtime
    } catch {
      /* 文件不存在 */
    }
  }
  return latest
}

/**
 * 核对 acp_delegate 子 Agent 的真实落地状态：
 * - `.out` 文件已写出 → `completed`
 * - `.activity` / `.session.jsonl` 最近仍在更新 → `running`
 * - 无产物或长时间静止 → `stale`（已死/已断开的历史残影）
 */
export function probeDelegateRunStates(
  runIds: unknown[],
  staleMs = DEFAULT_DELEGATE_STALE_MS,
): Record<string, DelegateProbedState> {
  const dir = delegateDir()
  const result: Record<string, DelegateProbedState> = {}
  const now = Date.now()
  for (const runId of runIds) {
    if (typeof runId !== 'string') continue
    if (!dir || !RUN_ID_PATTERN.test(runId)) {
      result[runId] = 'stale'
      continue
    }
    if (existsSync(join(dir, `${runId}.out`))) {
      result[runId] = 'completed'
      continue
    }
    const lastWrite = latestMtimeMs([
      join(dir, `${runId}.activity`),
      join(dir, `${runId}.session.jsonl`),
    ])
    result[runId] = lastWrite > 0 && now - lastWrite <= staleMs ? 'running' : 'stale'
  }
  return result
}

/* ---------- 看门狗：把 runId → 派出它的会话 → 实时进度 串起来 ---------- */

/**
 * `.activity` 是宿主逐行追加的工具流水：`[tool] bash {...}` / `[done] read` / 文本行。
 * 渲染层只想知道「最近在干嘛」——从文件尾部倒着找最后一行工具活动即可，整文件可能有几 MB。
 */
export type DelegateActivity = { tool: string; at: number }

const ACTIVITY_TAIL_BYTES = 32 * 1024

export function parseDelegateActivity(runId: string): DelegateActivity | null {
  if (!RUN_ID_PATTERN.test(runId)) return null
  const dir = delegateDir()
  if (!dir) return null
  const file = join(dir, `${runId}.activity`)
  try {
    const info = statSync(file)
    const start = Math.max(0, info.size - ACTIVITY_TAIL_BYTES)
    const fd = openSync(file, 'r')
    try {
      const buffer = Buffer.alloc(info.size - start)
      readSync(fd, buffer, 0, buffer.length, start)
      const lines = buffer.toString('utf8').split('\n')
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim()
        const match = /^\[(?:tool|done)\]\s+(\S+)/.exec(line)
        if (match) return { tool: match[1], at: info.mtimeMs }
      }
    } finally {
      closeSync(fd)
    }
  } catch {
    /* 没有 activity 文件 */
  }
  return null
}

/** 管理条需要的一行：索引里的静态信息 + 文件系统的实况。 */
export type DelegateLaneSnapshot = IndexedDelegateLane & {
  /** 实况核对后的权威状态：running / completed / failed / cancelled / stale。 */
  state: string
  activity?: DelegateActivity
  /** 子会话 jsonl 的完整路径（点击预览用），不存在则为 null。 */
  sessionFile: string | null
}

function resolveLaneState(lane: IndexedDelegateLane, probed: DelegateProbedState): string {
  // transcript 里的终态行是权威（带 durationMs/file）；探针的 completed 只是 .out 存在的旁证。
  if (lane.status && lane.status !== 'running' && lane.status !== 'stale') return lane.status
  if (probed === 'completed') return 'completed'
  if (probed === 'running') return 'running'
  return lane.status === 'running' ? 'stale' : lane.status || 'stale'
}

/**
 * 一个会话派出的全部子代理快照。先对父 transcript 做一次增量刷新（只读追加字节，
 * 毫秒级），这样刚派出的子代理不等所在项目的下一次列表刷新就能进管理条。
 */
export async function delegateLanesForSession(
  sessionFile: string,
  options?: { userDataDir?: string; staleMs?: number },
): Promise<DelegateLaneSnapshot[]> {
  const lanes = await indexedDelegateLanesForFile(sessionFile, { userDataDir: options?.userDataDir })
  if (!lanes.length) return []
  const probed = probeDelegateRunStates(lanes.map((lane) => lane.runId), options?.staleMs)
  const files = resolveDelegateSessionFiles(lanes.map((lane) => lane.runId))
  return lanes.map((lane) => {
    const state = resolveLaneState(lane, probed[lane.runId] ?? 'stale')
    const snapshot: DelegateLaneSnapshot = {
      ...lane,
      state,
      sessionFile: files[lane.runId] ?? null,
    }
    if (state === 'running') {
      const activity = parseDelegateActivity(lane.runId)
      if (activity) snapshot.activity = activity
    }
    return snapshot
  })
}

/**
 * 全局「等待中」计数：temp 目录里还活着的 runId →（经 transcript 索引）派出它的会话。
 * 用 `.session.jsonl` 24h 内写过的文件做候选集，避免扫陈年残骸；返回值 key 是父会话路径。
 */
export function delegateWaitingCounts(options?: { userDataDir?: string; staleMs?: number }): Record<string, number> {
  const dir = delegateDir()
  const counts: Record<string, number> = {}
  if (!dir || !existsSync(dir)) return counts
  const cutoff = Date.now() - 24 * 60 * 60 * 1000
  let candidates: string[]
  try {
    candidates = readdirSync(dir)
      .filter((name) => name.endsWith('.session.jsonl'))
      .map((name) => name.slice(0, -'.session.jsonl'.length))
      .filter((runId) => RUN_ID_PATTERN.test(runId))
      .filter((runId) => {
        try {
          return statSync(join(dir, `${runId}.session.jsonl`)).mtimeMs >= cutoff
        } catch {
          return false
        }
      })
  } catch {
    return counts
  }
  if (!candidates.length) return counts
  const probed = probeDelegateRunStates(candidates, options?.staleMs)
  const live = candidates.filter((runId) => probed[runId] === 'running')
  if (!live.length) return counts
  const owners = delegateOwnersForRunIds(live, { userDataDir: options?.userDataDir })
  for (const runId of live) {
    const owner = owners[runId]
    if (!owner) continue
    counts[owner] = (counts[owner] ?? 0) + 1
  }
  return counts
}

/* ---------------- 全局花名册（底部状态栏「子代理」面板的数据源） ---------------- */

export type DelegateRosterEntry = {
  runId: string
  agent: string
  task: string
  /** 权威状态：running / completed / failed / cancelled / stale。 */
  state: string
  startedAt?: number
  durationMs?: number
  /** 派出它的父会话 transcript；派发车还没落盘时为 null。 */
  ownerSessionFile: string | null
  /** 子会话 jsonl 完整路径（点击预览用）。 */
  sessionFile: string | null
  activity?: DelegateActivity
}

/** temp 里 24h 内活过的全部 runId（不区分归属）。 */
function candidateRunIds(recentMs = 24 * 60 * 60 * 1000): string[] {
  const dir = delegateDir()
  if (!dir || !existsSync(dir)) return []
  const cutoff = Date.now() - recentMs
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.session.jsonl'))
      .map((name) => name.slice(0, -'.session.jsonl'.length))
      .filter((runId) => RUN_ID_PATTERN.test(runId))
      .filter((runId) => {
        try {
          return statSync(join(dir, `${runId}.session.jsonl`)).mtimeMs >= cutoff
        } catch {
          return false
        }
      })
  } catch {
    return []
  }
}

function sessionRootsDir(agentDir?: string): string {
  const base =
    agentDir ??
    (process.env.PI_CODING_AGENT_DIR
      ? process.env.PI_CODING_AGENT_DIR.replace(/^~/, homedir())
      : join(homedir(), '.pi', 'agent'))
  return join(base, 'sessions')
}

/**
 * 归属补扫：transcript 索引还没收录的 runId，去会话根目录近期写过的 transcript 里找。
 * 只扫 mtime 在窗口内的文件（一个能跑的子代理，其父 transcript 必然近期在写），
 * 每文件一次增量消费——已扫过的按缓存秒回，轮询成本摊平到毫秒级。
 */
async function resolveOwnersWithTranscriptScan(
  runIds: string[],
  options?: { userDataDir?: string; agentDir?: string },
): Promise<Record<string, string>> {
  const owners = delegateOwnersForRunIds(runIds, { userDataDir: options?.userDataDir })
  const missing = runIds.filter((runId) => !owners[runId])
  if (!missing.length) return owners
  const roots = sessionRootsDir(options?.agentDir)
  const cutoff = Date.now() - 24 * 60 * 60 * 1000
  const transcripts: string[] = []
  try {
    for (const dir of readdirSync(roots)) {
      const full = join(roots, dir)
      try {
        if (!statSync(full).isDirectory()) continue
        for (const name of readdirSync(full)) {
          if (!name.endsWith('.jsonl')) continue
          const file = join(full, name)
          try {
            if (statSync(file).mtimeMs >= cutoff) transcripts.push(file)
          } catch {
            /* 文件刚好被清掉 */
          }
        }
      } catch {
        /* 目录不可读 */
      }
    }
  } catch {
    return owners
  }
  // 增量扫每个近期 transcript：索引器会把发现的 delegate lane 收进缓存，
  // 扫完再反查一次归属。concurrency 不高，窗口内文件通常一只手数得过来。
  for (const file of transcripts.slice(0, 40)) {
    try {
      await indexedDelegateLanesForFile(file, { userDataDir: options?.userDataDir })
    } catch {
      /* 单个文件损坏不拖垮整轮 */
    }
  }
  const secondPass = delegateOwnersForRunIds(missing, { userDataDir: options?.userDataDir })
  return { ...owners, ...secondPass }
}

/**
 * 全部工作区的子代理花名册。成员身份以父 transcript 的索引为准（agent/task/startedAt），
 * 实况以 temp 文件探针为准（state/activity）；还没归属的（父 transcript 没来得及写）
 * 也列出来——它们恰恰是用户最想看到的「刚派出去」的那些。
 */
export async function delegateRoster(options?: { userDataDir?: string; agentDir?: string }): Promise<DelegateRosterEntry[]> {
  const candidates = candidateRunIds()
  if (!candidates.length) return []
  const probed = probeDelegateRunStates(candidates)
  const owners = await resolveOwnersWithTranscriptScan(candidates, options)
  const files = resolveDelegateSessionFiles(candidates)
  const entries: DelegateRosterEntry[] = []
  for (const runId of candidates) {
    const owner = owners[runId] ?? null
    let lane: IndexedDelegateLane | undefined
    if (owner) {
      const lanes = await indexedDelegateLanesForFile(owner, { userDataDir: options?.userDataDir, refresh: false })
      lane = lanes.find((item) => item.runId === runId)
    }
    const state = lane
      ? resolveLaneState(lane, probed[runId] ?? 'stale')
      : probed[runId] === 'running'
        ? 'running'
        : probed[runId] ?? 'stale'
    const entry: DelegateRosterEntry = {
      runId,
      agent: lane?.agent ?? 'agent',
      task: lane?.task ?? '',
      state,
      startedAt: lane?.startedAt,
      durationMs: lane?.durationMs,
      ownerSessionFile: owner,
      sessionFile: files[runId] ?? null,
    }
    if (state === 'running') {
      const activity = parseDelegateActivity(runId)
      if (activity) entry.activity = activity
    }
    entries.push(entry)
  }
  // 在跑的排前，其余按开始时间倒序——花名册是「现在谁还醒着」优先。
  entries.sort((a, b) => {
    const liveA = a.state === 'running' ? 1 : 0
    const liveB = b.state === 'running' ? 1 : 0
    if (liveA !== liveB) return liveB - liveA
    return (b.startedAt ?? 0) - (a.startedAt ?? 0)
  })
  return entries
}
