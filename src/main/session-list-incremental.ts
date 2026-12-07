import { existsSync, readFileSync, writeFileSync } from 'fs'
import { open, readdir, stat } from 'fs/promises'
import { homedir } from 'os'
import { join, resolve } from 'path'

/**
 * Session list for a project without re-reading every transcript.
 *
 * pi's SessionManager.list() streams every .jsonl in the project's session dir on each call (for
 * a busy project: 150 files / 600MB → ~1.6s, plus ~0.9s to import the SDK on a cold preview
 * process). Transcripts are append-only, so keep per-file state keyed by (size, mtime):
 *  - unchanged files are reused as-is;
 *  - grown files only parse the appended bytes;
 *  - everything else is parsed once. State is persisted under userData so a cold start only stats.
 * Row semantics mirror the SDK's buildSessionInfo (header, session_info name, message count,
 * first user text, last user/assistant activity), minus the unused allMessagesText.
 */

const FIRST_MESSAGE_MAX = 4000
const CONCURRENCY = 8
// v3: added lastUserMessageTime. The rename forces one re-parse instead of trusting v2 states
// that cannot answer "when did the user last send a message" without it.
// v4: added indexed delegate lanes (acp_delegate toolResult rows). v3 states cannot answer
// "which delegates did this session dispatch" without re-reading, so force one re-parse.
const CACHE_FILE = 'session-list-cache.v4.json'
/** Per-session cap on indexed delegate lanes — a session can dispatch hundreds over its life. */
const DELEGATE_INDEX_CAP = 200

type FileState = {
  size: number
  mtimeMs: number
  /** Bytes consumed through the last complete line. */
  offset: number
  valid: boolean
  headerSeen: boolean
  id?: string
  cwd?: string
  parentSessionPath?: string
  headerTimestamp?: string
  /** Timestamp of the first entry after the header; fork/clone copies keep the source's timestamps. */
  firstEntryTimestamp?: string
  name?: string
  messageCount: number
  firstMessage: string
  lastActivityTime?: number
  /** Timestamp of the newest *user* message — the moment the user last hit send. */
  lastUserMessageTime?: number
  /** acp_delegate lanes indexed from toolResult rows, keyed by insertion; merged per runId. */
  delegates?: IndexedDelegateLane[]
}

/**
 * One acp_delegate lane as reconstructed from the parent's transcript. The tool result carries
 * `details.kind === 'delegate'` twice per run: once at dispatch (status 'running') and once when
 * the completion notification triggers the parent's resume turn (status terminal + duration/file).
 * This is the only durable mapping between a runId and the session that dispatched it — the
 * delegate's own transcript is a root session with no parentSession pointer.
 */
export type IndexedDelegateLane = {
  runId: string
  agent: string
  task: string
  status: string
  /** Timestamp of the dispatch row — the lane's birth. */
  startedAt?: number
  /** Timestamp of the newest row seen for this runId. */
  updatedAt?: number
  durationMs?: number
  file?: string
  preview?: string
}

export type IncrementalSessionRow = {
  path: string
  id: string
  cwd: string
  name?: string
  parentSessionPath?: string
  /** The session was forked/cloned from `parentSessionPath` (not a subagent child of it). */
  forked?: boolean
  created: Date
  modified: Date
  /** Newest user message (send time), not the newest assistant/tool activity. */
  lastUserMessageTime?: number
  messageCount: number
  firstMessage: string
}

let states: Map<string, FileState> | null = null
let cachePath: string | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null

function loadStates(userDataDir: string | undefined): Map<string, FileState> {
  if (states) return states
  states = new Map()
  if (!userDataDir) return states
  cachePath = join(userDataDir, CACHE_FILE)
  try {
    if (existsSync(cachePath)) {
      const raw = JSON.parse(readFileSync(cachePath, 'utf8')) as Record<string, FileState>
      for (const [path, state] of Object.entries(raw)) states.set(path, state)
    }
  } catch {
    /* corrupt cache: rebuild */
  }
  return states
}

function scheduleSave(): void {
  if (!cachePath || saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    try {
      writeFileSync(cachePath!, JSON.stringify(Object.fromEntries(states ?? [])))
    } catch {
      /* read-only / foreign fs (e.g. WSL mount): keep the in-memory cache only */
    }
  }, 500)
  saveTimer.unref?.()
}

function expandTilde(p: string): string {
  const t = p.trim()
  if (t === '~') return homedir()
  if (t.startsWith('~/') || t.startsWith('~\\')) return join(homedir(), t.slice(2))
  return t
}

/** Same derivation as the SDK's getDefaultAgentDir + getDefaultSessionDirPath. */
export function defaultSessionDirFor(cwd: string, agentDir?: string): string {
  const dir = resolve(agentDir ?? (process.env.PI_CODING_AGENT_DIR ? expandTilde(process.env.PI_CODING_AGENT_DIR) : join(homedir(), '.pi', 'agent')))
  const resolvedCwd = resolve(cwd)
  const safe = `--${resolvedCwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`
  return join(dir, 'sessions', safe)
}

type Json = Record<string, unknown>

function textOf(message: Json): string {
  const content = message.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => (block as Json)?.type === 'text')
    .map((block) => String((block as Json).text ?? ''))
    .join(' ')
}

function applyLine(state: FileState, line: string): void {
  if (!line.trim()) return
  let entry: Json
  try {
    entry = JSON.parse(line) as Json
  } catch {
    return
  }
  if (!state.headerSeen) {
    state.headerSeen = true
    if (entry.type !== 'session') {
      state.valid = false
      return
    }
    state.valid = true
    state.id = String(entry.id ?? '')
    state.cwd = typeof entry.cwd === 'string' ? entry.cwd : ''
    state.parentSessionPath = typeof entry.parentSession === 'string' ? entry.parentSession : undefined
    state.headerTimestamp = typeof entry.timestamp === 'string' ? entry.timestamp : undefined
    return
  }
  if (!state.valid) return
  if (state.firstEntryTimestamp === undefined && typeof entry.timestamp === 'string') {
    state.firstEntryTimestamp = entry.timestamp
  }
  if (entry.type === 'session_info') {
    state.name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : undefined
  }
  if (entry.type !== 'message') return
  // Delegate lanes are toolResult rows — extracted here, before the user/assistant filter below.
  indexDelegateLine(state, entry)
  state.messageCount++
  const message = entry.message as Json | undefined
  if (!message || typeof message.role !== 'string' || !('content' in message)) return
  if (message.role !== 'user' && message.role !== 'assistant') return
  const activity =
    typeof message.timestamp === 'number' ? message.timestamp : new Date(String(entry.timestamp)).getTime()
  if (!Number.isNaN(activity)) state.lastActivityTime = Math.max(state.lastActivityTime ?? 0, activity)
  // 侧栏的"几分钟前"和项目内排序都用这一条：用户按下发送的时间，不是 AI 最后写完的时间。
  if (message.role === 'user' && !Number.isNaN(activity)) {
    state.lastUserMessageTime = Math.max(state.lastUserMessageTime ?? 0, activity)
  }
  if (!state.firstMessage && message.role === 'user') {
    const text = textOf(message)
    if (text) state.firstMessage = text.slice(0, FIRST_MESSAGE_MAX)
  }
}

function indexDelegateLine(state: FileState, entry: Json): void {
  const message = entry.message as Json | undefined
  const details = message?.details as Json | undefined
  if (!details || details.kind !== 'delegate') return
  const runId = typeof details.runId === 'string' ? details.runId : ''
  if (!runId) return
  const stamp =
    typeof message?.timestamp === 'number' ? message.timestamp : Date.parse(String(entry.timestamp ?? ''))
  const at = Number.isNaN(stamp) ? undefined : stamp
  const status = typeof details.status === 'string' ? details.status : ''
  const lanes = (state.delegates ??= [])
  let lane = lanes.find((item) => item.runId === runId)
  if (!lane) {
    if (lanes.length >= DELEGATE_INDEX_CAP) return
    lane = {
      runId,
      agent: typeof details.agent === 'string' ? details.agent : 'agent',
      task: typeof details.task === 'string' ? details.task : '',
      status,
      startedAt: at,
      updatedAt: at,
    }
    lanes.push(lane)
    return
  }
  if (at !== undefined && (lane.updatedAt ?? 0) <= at) {
    // A terminal row must never be overwritten by a replayed dispatch row, and a fresh row
    // never downgrades a lane that already terminated — same precedence as the renderer merge.
    lane.status = status
    lane.updatedAt = at
    if (typeof details.durationMs === 'number') lane.durationMs = details.durationMs
    if (typeof details.file === 'string') lane.file = details.file
    if (typeof details.preview === 'string') lane.preview = details.preview
  }
}

const NEWLINE = 0x0a

/** Parse complete lines from `state.offset` to EOF; a trailing partial line waits for next time. */
async function consume(path: string, state: FileState, size: number): Promise<void> {
  const handle = await open(path, 'r')
  try {
    const chunkSize = 1 << 20
    let position = state.offset
    let carry: Buffer = Buffer.alloc(0)
    while (position < size) {
      const buffer = Buffer.allocUnsafe(Math.min(chunkSize, size - position))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
      if (bytesRead <= 0) break
      position += bytesRead
      const data = carry.length ? Buffer.concat([carry, buffer.subarray(0, bytesRead)]) : buffer.subarray(0, bytesRead)
      let start = 0
      for (let i = data.indexOf(NEWLINE); i >= 0; i = data.indexOf(NEWLINE, start)) {
        applyLine(state, data.toString('utf8', start, i))
        state.offset += i + 1 - start
        start = i + 1
        if (state.headerSeen && !state.valid) return
      }
      carry = Buffer.from(data.subarray(start))
    }
  } finally {
    await handle.close()
  }
}

function freshState(): FileState {
  return { size: 0, mtimeMs: 0, offset: 0, valid: false, headerSeen: false, messageCount: 0, firstMessage: '' }
}

async function refreshFile(path: string, known: FileState | undefined): Promise<FileState | null> {
  let info
  try {
    info = await stat(path)
  } catch {
    return null
  }
  if (known && known.size === info.size && known.mtimeMs === info.mtimeMs) return known
  // Append-only transcripts: a grown file only needs its new bytes. Anything else → full parse.
  const state = known && known.valid && info.size > known.size ? { ...known } : freshState()
  await consume(path, state, info.size)
  state.size = info.size
  state.mtimeMs = info.mtimeMs
  return state
}

/**
 * pi writes the same `parentSession` header for forks/clones and for subagent children. A fork
 * copies the source branch with its original entry timestamps, so its first entry predates the
 * header; a child session only has entries written after its header.
 */
function isForkedSession(state: FileState): boolean {
  if (!state.parentSessionPath || !state.headerTimestamp || !state.firstEntryTimestamp) return false
  const header = Date.parse(state.headerTimestamp)
  const first = Date.parse(state.firstEntryTimestamp)
  return !Number.isNaN(header) && !Number.isNaN(first) && first < header
}

function toRow(path: string, state: FileState): IncrementalSessionRow | null {
  if (!state.valid || !state.headerTimestamp) return null
  const headerTime = new Date(state.headerTimestamp).getTime()
  const modified =
    state.lastActivityTime && state.lastActivityTime > 0
      ? new Date(state.lastActivityTime)
      : !Number.isNaN(headerTime)
        ? new Date(headerTime)
        : new Date(state.mtimeMs)
  return {
    path,
    id: state.id ?? '',
    cwd: state.cwd ?? '',
    name: state.name,
    parentSessionPath: state.parentSessionPath,
    forked: isForkedSession(state),
    created: new Date(state.headerTimestamp),
    modified,
    lastUserMessageTime: state.lastUserMessageTime,
    messageCount: state.messageCount,
    firstMessage: state.firstMessage || '(no messages)',
  }
}

/** Returns null when the session dir cannot be derived/found (caller falls back to the SDK). */
export async function listSessionsIncremental(
  cwd: string,
  options?: { userDataDir?: string; agentDir?: string },
): Promise<IncrementalSessionRow[] | null> {
  const dir = defaultSessionDirFor(cwd, options?.agentDir)
  if (!existsSync(dir)) return null
  const cache = loadStates(options?.userDataDir)
  const files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl')).map((f) => join(dir, f))
  const rows: IncrementalSessionRow[] = []
  let changed = false
  let next = 0
  const worker = async () => {
    while (next < files.length) {
      const path = files[next++]
      const known = cache.get(path)
      const state = await refreshFile(path, known)
      if (!state) {
        if (known) {
          cache.delete(path)
          changed = true
        }
        continue
      }
      if (state !== known) {
        cache.set(path, state)
        changed = true
      }
      const row = toRow(path, state)
      if (row) rows.push(row)
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, worker))
  // Forget files deleted from this dir.
  const present = new Set(files)
  for (const path of cache.keys()) {
    if (path.startsWith(dir) && !present.has(path)) {
      cache.delete(path)
      changed = true
    }
  }
  if (changed) scheduleSave()
  rows.sort((a, b) => b.modified.getTime() - a.modified.getTime())
  return rows
}

/**
 * Indexed delegate lanes of one transcript. `refresh` pulls any appended bytes in first so a lane
 * dispatched moments ago is visible without waiting for the owning project's next list refresh;
 * pass `refresh: false` when the caller just wants whatever the cache already knows.
 */
export async function indexedDelegateLanesForFile(
  path: string,
  options?: { userDataDir?: string; refresh?: boolean },
): Promise<IndexedDelegateLane[]> {
  const cache = loadStates(options?.userDataDir)
  let state = cache.get(path)
  if (options?.refresh !== false) {
    if (!existsSync(path)) {
      // 文件已被删除/移走：cache 里的幽灵条目必须清掉，
      // 否则 delegateOwnerForRunId 会永远返回一个不存在的主人。
      if (state) {
        cache.delete(path)
        scheduleSave()
      }
      state = undefined
    } else {
      try {
        const refreshed = await refreshFile(path, state)
        state = refreshed ?? undefined
        if (refreshed) {
          cache.set(path, refreshed)
          scheduleSave()
        }
      } catch {
        /* keep the cached view */
      }
    }
  }
  return state?.delegates ?? []
}

/** Reverse lookup: which transcript dispatched this runId, according to the cache. */
export function delegateOwnerForRunId(runId: string, options?: { userDataDir?: string }): string | null {
  const cache = loadStates(options?.userDataDir)
  for (const [path, state] of cache) {
    if (state.delegates?.some((lane) => lane.runId === runId)) return path
  }
  return null
}

/** Batch reverse lookup in a single pass over the cache — the attention poller's shape. */
export function delegateOwnersForRunIds(runIds: string[], options?: { userDataDir?: string }): Record<string, string> {
  const wanted = new Set(runIds)
  const owners: Record<string, string> = {}
  if (!wanted.size) return owners
  const cache = loadStates(options?.userDataDir)
  for (const [path, state] of cache) {
    if (!state.delegates) continue
    for (const lane of state.delegates) {
      if (wanted.has(lane.runId) && !(lane.runId in owners)) owners[lane.runId] = path
    }
    if (Object.keys(owners).length >= wanted.size) break
  }
  return owners
}

export function resetIncrementalSessionListForTests(): void {
  states = null
  cachePath = null
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
}
