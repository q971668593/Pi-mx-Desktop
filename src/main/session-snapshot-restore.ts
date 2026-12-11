/**
 * 会话回退时的工作区文件恢复（温和版，替代 pi-rewind 上游的 reset --hard）。
 *
 * 语义：用户把对话回退到某个节点 ⇒ 该节点**之后**的对话不再发生 ⇒ 那段时间 agent
 * 对文件做的改动也应当不存在。恢复动作：
 *   1. 找到最后一个不晚于目标节点时间戳的检查点（resume 兜底）；
 *   2. 快照 tree 与当前工作区做内容寻址对比：
 *      - 快照里有/内容不同的文件 → 按快照 blob 逐字节写回；
 *      - 快照里存在、后来被删掉的文件 → 从快照重建；
 *      - 快照之后**新增**的文件 → 进回收站（shell.trashItem，可恢复，不硬删）；
 *   3. 不动 git index、HEAD、已暂存内容——恢复后用户在 git-workspace 里自行决定
 *      提交/丢弃，与普通手工改文件后的体验一致；
 *   4. 快照时刻已存在的未跟踪文件（preexistingUntracked）不进回收站——
 *      那些是用户自己的文件，与回退无关。
 *
 * 局限（如实告知用户）：
 *   - 没装 pi-rewind / 非 git 仓库 → 没有快照，只能回退对话；
 *   - 检查点按轮次记，用户在同一轮里自己手动改的文件也会被快照语义一并还原，
 *     这是「回到那个时刻」的本来含义。
 */
import { shell } from 'electron'
import { existsSync, statSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'
import { listRewindCheckpoints, readCheckpointMeta } from './pi-rewind-read'
import { listTreeEntries, restoreFileFromTree, safeWorktreeRelPath } from './snapshot-tree'
import { runGit, gitExecBinary } from './git-workspace'

export type WorkspaceRestoreResult =
  | {
      ok: true
      restoredFiles: string[]
      trashedFiles: string[]
      checkpointDescription?: string
      checkpointTimestamp?: number
    }
  | { ok: false; reason: 'no-repo' | 'no-checkpoint' | 'error'; error?: string }

/** 大文件阈值与上游 pi-rewind 一致：快照里本来就没有它们，恢复时不应触碰。 */
const LARGE_FILE_SKIP_BYTES = 10 * 1024 * 1024

/** 上游快照明确排除的目录/文件（node_modules 等）——不进回收站、不写回。 */
const IGNORED_DIR_NAMES = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', '.turbo',
  'coverage', '.venv', 'venv', 'target', '.idea', '.vscode-test', '.mypy_cache',
  '.cache', '.tox', '__pycache__',
])

function isIgnoredForSnapshot(relPosix: string): boolean {
  return relPosix.split('/').some((c) => IGNORED_DIR_NAMES.has(c))
}

function normalizeAbs(cwd: string, relPosix: string): string | null {
  const abs = normalize(join(cwd, relPosix))
  const cwdNorm = normalize(cwd)
  if (!abs.startsWith(cwdNorm + sep) && abs !== cwdNorm) return null
  return abs
}

/** 当前工作区里的未跟踪文件（快照对照用）。返回 null = git 不可用。 */
async function listUntrackedFiles(cwd: string): Promise<string[] | null> {
  const r = await gitExecBinary(cwd, ['ls-files', '--others', '--exclude-standard', '-z'], {
    timeout: 8000,
    maxBuffer: 8 * 1024 * 1024,
  })
  if (!r.ok) return null
  return r.stdout.toString('utf-8').split('\0').filter(Boolean)
}

/**
 * 核心恢复：把工作区还原到 snapshotTreeSha 的状态。
 * 只做文件系统写与回收站移动，不动 git 元数据。
 */
export async function restoreWorkspaceToTree(
  cwd: string,
  snapshotTreeSha: string,
  preexistingUntracked: readonly string[],
): Promise<{ ok: true; restoredFiles: string[]; trashedFiles: string[] } | { ok: false; error: string }> {
  if (!/^[0-9a-f]{4,64}$/i.test(snapshotTreeSha)) return { ok: false, error: '非法 tree SHA' }

  // 1) 当前树：优先 HEAD tree（已提交部分），再用 ls-files --others 补未跟踪文件。
  //    注意：HEAD 之后用户手工新增且已 add 进 index 的文件，在 ls-files --others 里
  //    看不到，但回退语义同样要求处理——用 `ls-files --cached --others` 全覆盖。
  const tracked = await gitExecBinary(cwd, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    timeout: 8000,
    maxBuffer: 16 * 1024 * 1024,
  })
  if (!tracked.ok) return { ok: false, error: '当前目录不是 Git 仓库' }
  const currentFiles = new Set(
    tracked.stdout.toString('utf-8').split('\0').filter(Boolean).map((p) => p.replace(/\\/g, '/')),
  )

  // 2) 快照树
  const snapshotEntries = await listTreeEntries(cwd, snapshotTreeSha)
  if (!snapshotEntries) return { ok: false, error: '无法读取快照 tree' }
  const snapshotPaths = new Map<string, string>()
  for (const e of snapshotEntries) {
    if (e.type === 'blob') snapshotPaths.set(e.path, e.sha)
  }

  const preexisting = new Set(preexistingUntracked.map((p) => p.replace(/\\/g, '/')))
  const restoredFiles: string[] = []
  const trashedFiles: string[] = []
  const errors: string[] = []

  // 3) 快照之后新增的文件 → 回收站（排除快照时刻已存在的用户未跟踪文件与忽略目录）
  for (const rel of currentFiles) {
    if (snapshotPaths.has(rel)) continue
    if (preexisting.has(rel)) continue
    if (isIgnoredForSnapshot(rel)) continue
    const safe = safeWorktreeRelPath(rel)
    if (!safe) continue
    const abs = normalizeAbs(cwd, safe)
    if (!abs || !existsSync(abs)) continue
    try {
      const st = statSync(abs)
      if (!st.isFile()) continue
      // 超大文件上游从不进快照（>10MiB）——存在与否与回退无关，不动它
      if (st.size > LARGE_FILE_SKIP_BYTES) continue
      await shell.trashItem(abs)
      trashedFiles.push(safe)
    } catch {
      errors.push(`回收失败: ${safe}`)
    }
  }

  // 4) 快照里有、需要写回的文件（内容不同或已被删除）
  //    用 SHA 对比避免无谓写盘：当前文件 SHA 与快照一致则跳过。
  const currentShaByPath = new Map<string, string>()
  {
    const hashR = await gitExecBinary(
      cwd,
      ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--format=%(objectname) %(path)'],
      { timeout: 8000, maxBuffer: 16 * 1024 * 1024 },
    )
    // ls-files --format 对 untracked 没有 objectname（全零）——仅用来对已跟踪文件做短路，
    // untracked/零 SHA 一律按"需要对比"处理（读盘 hash 成本高于直接写，故对 untracked 直接写回更稳）。
    if (hashR.ok) {
      for (const record of hashR.stdout.toString('utf-8').split('\0')) {
        if (!record) continue
        const sp = record.indexOf(' ')
        if (sp <= 0) continue
        const sha = record.slice(0, sp)
        const path = record.slice(sp + 1).replace(/\\/g, '/')
        if (sha && path) currentShaByPath.set(path, sha)
      }
    }
  }

  const writeErrors: string[] = []
  for (const [rel, snapSha] of snapshotPaths) {
    const safe = safeWorktreeRelPath(rel)
    if (!safe) continue
    const abs = normalizeAbs(cwd, safe)
    if (!abs) continue
    // 已跟踪文件 SHA 一致且文件还在盘上 → 跳过（快照 SHA 与 index SHA 同口径，都是 blob hash）
    const curSha = currentShaByPath.get(rel)
    if (curSha && curSha === snapSha && existsSync(abs)) continue
    // 文件存在但 SHA 未知（untracked 或无 index 记录）：用 hash-object 现算一次避免误写用户内容？
    // —— 不。回退语义就是回到快照内容，已跟踪的判断足以做短路，untracked 直接覆盖写。
    const r = await restoreFileFromTree(cwd, snapshotTreeSha, rel)
    if (r.ok) restoredFiles.push(safe)
    else writeErrors.push(`${safe}: ${r.error}`)
  }

  if (writeErrors.length > 0) {
    errors.push(...writeErrors.slice(0, 5))
  }

  if (restoredFiles.length === 0 && trashedFiles.length === 0 && errors.length > 0) {
    return { ok: false, error: errors.join('; ') }
  }
  return { ok: true, restoredFiles, trashedFiles }
}

/**
 * 会话回退入口：按目标节点时间戳选检查点并恢复工作区。
 * @param targetTimestampMs 回退目标消息（用户消息）的 timestamp（epoch ms）。
 *        恢复用「不晚于该时刻的最晚检查点」——该时刻之后轮次的快照不含在内。
 */
export async function restoreWorkspaceForRewind(
  cwd: string,
  sessionId: string | undefined,
  targetTimestampMs: number,
): Promise<WorkspaceRestoreResult> {
  const inRepo = runGit(cwd, ['rev-parse', '--is-inside-work-tree'], { timeout: 5000 })
  if (!inRepo.ok || !inRepo.stdout.includes('true')) return { ok: false, reason: 'no-repo' }

  const checkpoints = listRewindCheckpoints(cwd, sessionId)
  if (checkpoints.length === 0) return { ok: false, reason: 'no-checkpoint' }

  // 不晚于目标时刻的最晚快照；resume（turnIndex 0）天然满足条件，兜底成立
  const candidates = checkpoints
    .filter((cp) => cp.timestamp > 0 && cp.timestamp <= targetTimestampMs)
    .sort((a, b) => b.timestamp - a.timestamp)
  const cp = candidates[0]
  if (!cp) return { ok: false, reason: 'no-checkpoint' }

  const meta = readCheckpointMeta(cwd, cp.id)
  const preexisting = meta?.preexistingUntrackedFiles ?? []

  const result = await restoreWorkspaceToTree(cwd, cp.worktreeTreeSha, preexisting)
  if (!result.ok) return { ok: false, reason: 'error', error: result.error }
  return {
    ok: true,
    restoredFiles: result.restoredFiles,
    trashedFiles: result.trashedFiles,
    checkpointDescription: cp.description,
    checkpointTimestamp: cp.timestamp,
  }
}
