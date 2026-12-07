import { archiveSession } from './session-archive-store'

/**
 * 对话自动归档：超过一周没人说话的会话，从侧栏自动收进「归档对话」。
 *
 * 规则（一条会话满足全部条件才归档）：
 *   1. 活跃度时间（最后一次发消息；没有就用文件更新时间）距今超过 AUTO_ARCHIVE_STALE_MS；
 *   2. 不是置顶会话（置顶是本机用户对「我在用」的显式表达，任何情况下都不动）；
 *   3. 没有活着的 worker 绑定（正在跑/挂着的会话动了会让界面状态错乱）；
 *   4. 不是中断待恢复的会话（用户还没决定怎么处理）。
 *
 * 子代理子会话各自按自己的活跃度独立判断，不跟着父级走：父级被归档时
 * 侧栏本来就会整棵藏起，子会话归不归档用户感知一样，独立判断规则最简单、最可预期。
 *
 * 置顶保护是尽力而为：pin 存在渲染进程的 localStorage，主进程只靠渲染进程开机
 * 全量推送的内存副本。渲染进程先于任何 session.list 推送（见 pinned-sessions.ts），
 * 所以正常启动顺序下保护是完整的。
 */

/** 超过一周没动静就算「陈旧」。 */
export const AUTO_ARCHIVE_STALE_MS = 7 * 24 * 60 * 60 * 1000
/** 同一工作区两次清扫的最小间隔：归档要过一遍全量索引，不能每次列会话都做。 */
export const AUTO_ARCHIVE_SWEEP_INTERVAL_MS = 60 * 60 * 1000

/** 渲染进程推送过来的置顶 key（正斜杠归一格式，见 @shared/session-file-key）。 */
const pinnedKeys = new Set<string>()
/** 每个工作区最近一次清扫时间；0 = 还没扫过。 */
const lastSweepAt = new Map<string, number>()
/** 同一工作区的并发清扫合并成一次。 */
const inflightSweeps = new Map<string, Promise<number>>()

/** 渲染进程把本机置顶集合整体推过来（开机一次 + 每次变动）。 */
export function syncPinnedSessionKeys(keys: Iterable<string>): void {
  pinnedKeys.clear()
  for (const key of keys) {
    const normalized = String(key || '').trim()
    if (normalized) pinnedKeys.add(normalized)
  }
}

/** 判断某个 key 是否被用户置顶。key 用 renderer 的正斜杠格式；主进程路径要先转换。 */
export function isSessionKeyPinned(rendererKey: string): boolean {
  return pinnedKeys.has(rendererKey)
}

/**
 * 把主进程路径（Windows 反斜杠）换算成渲染进程的 pin key 格式（正斜杠）。
 * 与 @shared/session-file-key 的 normalizeSessionFileKey 逐字节对齐，但不做 resolve——
 * pin key 本身也不是 resolve 过的绝对路径，两边都从同一个原始 sessionFile 字符串出发。
 */
export function pinKeyForMainPath(sessionFile: string): string {
  const raw = String(sessionFile || '').trim()
  if (!raw) return ''
  let key = raw.replace(/\\/g, '/')
  if (key.startsWith('//')) {
    key = `//${key.slice(2).replace(/\/+/g, '/')}`
  } else {
    key = key.replace(/\/+/g, '/')
  }
  if (/^[a-zA-Z]:\//.test(key)) {
    key = key.charAt(0).toUpperCase() + key.slice(1)
  }
  return key
}

export type AutoArchiveCandidate = {
  sessionFile: string
  /** 活跃度毫秒时间戳：lastUserMessageTime ?? lastActivityTime；都没有的会话按不陈旧处理。 */
  activityAt: number
  title: string
}

/**
 * 从一批候选里挑出该归档的，逐条写入归档档案。返回归档条数。
 * 依赖（live 判断、中断判断）由调用方注入，方便测试也不把 worker-manager 的
 * 依赖图拉进这个纯逻辑模块。
 */
export function pickAutoArchiveTargets(
  candidates: AutoArchiveCandidate[],
  opts: {
    now?: number
    isLive?: (sessionFile: string) => boolean
    isInterrupted?: (sessionFile: string) => boolean
    alreadyArchived?: (sessionFile: string) => boolean
  } = {},
): AutoArchiveCandidate[] {
  const now = opts.now ?? Date.now()
  const cutoff = now - AUTO_ARCHIVE_STALE_MS
  const out: AutoArchiveCandidate[] = []
  for (const row of candidates) {
    if (!row.sessionFile || !row.activityAt) continue
    if (row.activityAt >= cutoff) continue
    if (pinnedKeys.has(pinKeyForMainPath(row.sessionFile))) continue
    if (opts.isLive?.(row.sessionFile)) continue
    if (opts.isInterrupted?.(row.sessionFile)) continue
    if (opts.alreadyArchived?.(row.sessionFile)) continue
    out.push(row)
  }
  return out
}

/**
 * 对一个工作区跑一遍自动归档。自带节流与并发合并；
 * 返回值 = 本次新归档的条数（被节流跳过返回 -1，调用方区分「没扫」和「扫了没有」）。
 */
export async function sweepWorkspaceAutoArchive(
  workspaceId: string,
  collect: () => Promise<AutoArchiveCandidate[]>,
  opts: {
    isLive?: (sessionFile: string) => boolean
    isInterrupted?: (sessionFile: string) => boolean
    alreadyArchived?: (sessionFile: string) => boolean
    archive?: (input: { sessionFile: string; workspaceId: string; title: string }) => unknown
    force?: boolean
  } = {},
): Promise<number> {
  const workspace = String(workspaceId || '').trim()
  if (!workspace) return -1
  const now = Date.now()
  if (!opts.force && now - (lastSweepAt.get(workspace) ?? 0) < AUTO_ARCHIVE_SWEEP_INTERVAL_MS) return -1
  const inflight = inflightSweeps.get(workspace)
  if (inflight) return inflight
  lastSweepAt.set(workspace, now)
  const run = (async () => {
    const candidates = await collect()
    const targets = pickAutoArchiveTargets(candidates, opts)
    let archived = 0
    for (const target of targets) {
      const write = opts.archive ?? archiveSession
      const entry = write({ sessionFile: target.sessionFile, workspaceId: workspace, title: target.title })
      if (entry) archived += 1
    }
    return archived
  })()
  inflightSweeps.set(workspace, run)
  try {
    return await run
  } finally {
    inflightSweeps.delete(workspace)
  }
}

/** 测试用：清空节流与 pin 状态。 */
export function resetAutoArchiveStateForTests(): void {
  pinnedKeys.clear()
  lastSweepAt.clear()
  inflightSweeps.clear()
}
