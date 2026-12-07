/**
 * 委派任务正文落盘（吸收自 dsh-jailbreak-workflow 的「任务正文分离」）。
 *
 * 上游原话（compile.ts:264）：执行者只读自己那份任务正文，「不靠编排者转述 ——
 * 转述几轮之后，同一份文件每轮的写法都不一样」。我们这边 acp_delegate 的 task 由
 * 主助手每次现写，于是同类任务在不同轮次里描述会漂，事后也没法比对。
 *
 * 做法：
 *   - 每次派发的任务正文按内容寻址落盘：<userData>/delegate-tasks/<sha8>/task.md
 *   - 索引记 runId ↔ sha8 的关系；同一份正文被再次派发时标记 replayed（这就是复用成功的信号）
 *   - 同一内容只占一个目录，正文永远只有一份
 *
 * 只写入、不参与派发决策：pi 内置的 acp_delegate 仍然接收原样的 task。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DIR_NAME = 'delegate-tasks'
const ID_RE = /^[0-9a-f]{8}$/
const INDEX_LIMIT = 500
const TITLE_MAX = 120

export interface DelegateTaskArchive {
  sha8: string
  /** task.md 绝对路径 */
  file: string
  chars: number
  /** 标题 = 正文第一行（截断），方便列表里认人 */
  title: string
  /** 这份正文此前已经被别的 runId 用过 —— 说明同一份说明被复用 */
  replayed: boolean
}

interface DelegateTaskIndexEntry {
  sha8: string
  runIds: string[]
  agent: string
  title: string
  chars: number
  createdAt: string
  updatedAt: string
}

interface DelegateTaskIndex {
  tasks: DelegateTaskIndexEntry[]
}

export function delegateTasksDir(userDataDir: string): string {
  return join(userDataDir, DIR_NAME)
}

function sha8(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 8)
}

function titleOf(task: string): string {
  const line = task
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0)
  return (line ?? '').slice(0, TITLE_MAX)
}

function readIndex(dir: string): DelegateTaskIndex {
  const file = join(dir, 'index.json')
  try {
    if (!existsSync(file)) return { tasks: [] }
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<DelegateTaskIndex>
    const tasks = Array.isArray(raw.tasks) ? raw.tasks : []
    return {
      tasks: tasks
        .filter((t): t is DelegateTaskIndexEntry => {
          if (!t || typeof t !== 'object') return false
          const rec = t as unknown as Record<string, unknown>
          return typeof rec.sha8 === 'string' && ID_RE.test(rec.sha8)
        })
        .map((t) => ({
          sha8: t.sha8,
          runIds: Array.isArray(t.runIds) ? t.runIds.filter((id): id is string => typeof id === 'string') : [],
          agent: typeof t.agent === 'string' ? t.agent : '',
          title: typeof t.title === 'string' ? t.title : '',
          chars: Number.isFinite(t.chars) ? Math.max(0, Math.round(t.chars)) : 0,
          createdAt: typeof t.createdAt === 'string' ? t.createdAt : new Date(0).toISOString(),
          updatedAt: typeof t.updatedAt === 'string' ? t.updatedAt : new Date(0).toISOString(),
        })),
    }
  } catch {
    return { tasks: [] }
  }
}

function writeIndex(dir: string, index: DelegateTaskIndex): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.json'), `${JSON.stringify(index, null, 2)}\n`, 'utf8')
}

/**
 * 归档一份任务正文。空正文直接忽略（acp_delegate 的 task 允许为空，空的没有归档价值）。
 * 同内容再次出现：不重写正文，只把 runId 追加进索引并标记 replayed。
 */
export function archiveDelegateTask(
  input: { runId: string; agent?: string; task: string },
  options?: { userDataDir: string },
): DelegateTaskArchive | null {
  const userDataDir = options?.userDataDir
  if (!userDataDir) return null
  const task = String(input.task ?? '').trim()
  if (!task) return null
  const runId = String(input.runId ?? '').trim()
  const agent = String(input.agent ?? '').trim()
  const dir = delegateTasksDir(userDataDir)
  const id = sha8(task)
  const file = join(dir, id, 'task.md')
  const index = readIndex(dir)
  const existing = index.tasks.find((t) => t.sha8 === id)
  const now = new Date().toISOString()

  const replayed = !!existing && existing.runIds.some((rid) => rid && rid !== runId)
  let created = false
  if (!existsSync(file)) {
    mkdirSync(join(dir, id), { recursive: true })
    writeFileSync(file, task.endsWith('\n') ? task : `${task}\n`, 'utf8')
    created = true
  }

  const entry: DelegateTaskIndexEntry = existing
    ? {
        ...existing,
        agent: agent || existing.agent,
        title: existing.title || titleOf(task),
        runIds: runId && !existing.runIds.includes(runId) ? [...existing.runIds, runId].slice(-50) : existing.runIds,
        updatedAt: now,
      }
    : {
        sha8: id,
        runIds: runId ? [runId] : [],
        agent,
        title: titleOf(task),
        chars: task.length,
        createdAt: now,
        updatedAt: now,
      }

  const rest = index.tasks.filter((t) => t.sha8 !== id)
  const next = [entry, ...rest]
  for (const dropped of next.slice(INDEX_LIMIT)) {
    // 索引淘汰时正文一并删，目录不会无限长；被淘汰的正文再出现会重新写回
    try {
      rmSync(join(dir, dropped.sha8), { recursive: true, force: true })
    } catch {
      /* 删不掉不影响正确性 */
    }
  }
  writeIndex(dir, { tasks: next.slice(0, INDEX_LIMIT) })

  return { sha8: id, file, chars: task.length, title: entry.title, replayed: replayed && !created }
}

/** 批量归档（花名册刷新时顺手做，全是幂等写）。 */
export function archiveDelegateTasks(
  entries: { runId: string; agent?: string; task: string }[],
  options?: { userDataDir: string },
): Record<string, DelegateTaskArchive> {
  const out: Record<string, DelegateTaskArchive> = {}
  for (const entry of entries) {
    try {
      const archived = archiveDelegateTask(entry, options)
      if (archived) out[entry.runId] = archived
    } catch {
      /* 单条失败不影响其它条 */
    }
  }
  return out
}

export function listDelegateTasks(options: { userDataDir: string }): DelegateTaskIndexEntry[] {
  const dir = delegateTasksDir(options.userDataDir)
  const index = readIndex(dir)
  return index.tasks
    .filter((t) => existsSync(join(dir, t.sha8, 'task.md')))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
}

export function readDelegateTask(id: string, options: { userDataDir: string }): string | null {
  const key = String(id ?? '').trim()
  if (!ID_RE.test(key)) return null
  const file = join(delegateTasksDir(options.userDataDir), key, 'task.md')
  try {
    return existsSync(file) ? readFileSync(file, 'utf8') : null
  } catch {
    return null
  }
}

/** 手动存一份可复用的任务正文（派发前想固定写法时用）。 */
export function saveDelegateTaskTemplate(
  text: string,
  options: { userDataDir: string; label?: string; agent?: string },
): DelegateTaskArchive {
  const body = String(text ?? '').trim()
  if (!body) throw new Error('任务正文不能为空')
  const archived = archiveDelegateTask(
    { runId: '', agent: options.agent ?? '', task: body },
    { userDataDir: options.userDataDir },
  )
  if (!archived) throw new Error('归档目录不可用')
  return archived
}

/** 目录里实际存在的 sha8 子目录（清理孤儿用）。 */
export function delegateTaskDirs(userDataDir: string): string[] {
  const dir = delegateTasksDir(userDataDir)
  try {
    if (!existsSync(dir)) return []
    return readdirSync(dir).filter((name) => ID_RE.test(name))
  } catch {
    return []
  }
}
