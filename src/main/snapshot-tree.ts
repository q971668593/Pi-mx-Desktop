/**
 * 内容寻址快照读取/对比/按路径还原（T6）。
 *
 * 数据来源：pi-rewind 写入用户仓库对象库的检查点 commit（`refs/pi-checkpoints/*`），
 * commit message 里的 `worktree-tree` 行给出该时刻整棵工作树的 tree SHA——
 * git 对象库天然内容寻址（同内容同 SHA），本模块只做只读解析与受控回写。
 *
 * 纪律（05-代码质量）：
 * - 解析/归并全部为纯函数，不碰 fs/子进程，便于表驱动穷举测试；
 * - IO 统一走 `runGit`，批量调用，禁止 N×子进程循环（pi-rewind-read 先例）；
 * - 还原文件唯一入口 `restoreFileFromTree`：只写工作区文件，不动 index/HEAD，
 *   路径逃逸（`..`、绝对路径、UNC）一律拒绝。
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, sep } from 'node:path'
import { gitExecBinary } from './git-workspace'

// ---------------------------------------------------------------------------
// 类型

/** ls-tree 一行（扁平化后）：blob 为文件，tree 在递归展开后不会出现。 */
export type TreeEntry = {
  /** 仓库内 POSIX 风格相对路径（`src/a.ts`） */
  path: string
  mode: string
  type: 'blob' | 'tree'
  sha: string
  size?: number
}

export type TreeDiffStatus = 'added' | 'deleted' | 'modified'

export type TreeDiffEntry = {
  path: string
  status: TreeDiffStatus
  shaBefore?: string
  shaAfter?: string
  sizeBefore?: number
  sizeAfter?: number
}

export type SnapshotDiffResult =
  | { ok: true; entries: TreeDiffEntry[] }
  | { ok: false; error: string }

export type SnapshotFileResult =
  | { ok: true; path: string; content: string; truncated: boolean }
  | { ok: false; error: string }

/** 单文件读上限：diff 视图只展示文本，超大 blob 截断并标记。 */
export const MAX_BLOB_BYTES = 512 * 1024
/** diff 文件数上限：避免巨型 tree 对比撑爆 IPC。 */
export const MAX_DIFF_ENTRIES = 2000

// ---------------------------------------------------------------------------
// 纯函数：解析

/**
 * 解析 `git ls-tree -r -z -l` 的输出。
 * 行格式（NUL 分隔）：`<mode> <type> <sha>[ <size>]\t<path>`；tree 行 size 为 `-`。
 */
export function parseLsTreeOutput(raw: string): TreeEntry[] {
  const entries: TreeEntry[] = []
  for (const record of raw.split('\0')) {
    if (!record) continue
    const tab = record.indexOf('\t')
    if (tab <= 0) continue
    const meta = record.slice(0, tab).trim()
    const path = record.slice(tab + 1)
    if (!path) continue
    const parts = meta.split(/\s+/)
    if (parts.length < 3) continue
    const [mode, type, sha, sizeRaw] = parts
    const size = sizeRaw && sizeRaw !== '-' ? Number(sizeRaw) : undefined
    entries.push({
      path,
      mode,
      type: type === 'tree' ? 'tree' : 'blob',
      sha,
      size: Number.isFinite(size) ? size : undefined,
    })
  }
  return entries
}

/** 按路径建索引；tree 条目（目录）被忽略，只看 blob。 */
export function indexEntriesByPath(entries: readonly TreeEntry[]): Map<string, TreeEntry> {
  const map = new Map<string, TreeEntry>()
  for (const e of entries) {
    if (e.type === 'blob') map.set(e.path, e)
  }
  return map
}

/**
 * 两棵扁平 tree 的纯函数 diff：SHA 相同 = 未变（内容寻址的核心性质）。
 * 输出按 path 排序，保持稳定可断言。
 */
export function diffTreeEntries(
  before: readonly TreeEntry[],
  after: readonly TreeEntry[],
): TreeDiffEntry[] {
  const a = indexEntriesByPath(before)
  const b = indexEntriesByPath(after)
  const out: TreeDiffEntry[] = []
  for (const [path, entryB] of b) {
    const entryA = a.get(path)
    if (!entryA) {
      out.push({ path, status: 'added', shaAfter: entryB.sha, sizeAfter: entryB.size })
    } else if (entryA.sha !== entryB.sha) {
      out.push({
        path,
        status: 'modified',
        shaBefore: entryA.sha,
        shaAfter: entryB.sha,
        sizeBefore: entryA.size,
        sizeAfter: entryB.size,
      })
    }
  }
  for (const [path, entryA] of a) {
    if (!b.has(path)) {
      out.push({ path, status: 'deleted', shaBefore: entryA.sha, sizeBefore: entryA.size })
    }
  }
  out.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))
  return out
}

/**
 * 路径安全校验：拒绝绝对路径、`..` 逃逸、盘符/UNC、NUL。
 * 返回规范化后的 POSIX 相对路径，或 null。
 */
export function safeWorktreeRelPath(input: string): string | null {
  if (!input || input.includes('\0')) return null
  const p = input.replace(/\\/g, '/')
  if (p.startsWith('/')) return null
  if (/^[a-zA-Z]:/.test(p)) return null
  const norm = normalize(p).replace(/\\/g, '/')
  if (!norm || norm === '.') return null
  if (norm === '..' || norm.startsWith('../') || norm.split('/').includes('..')) return null
  if (isAbsolute(norm)) return null
  return norm
}

// ---------------------------------------------------------------------------
// IO 层（runGit 注入边界）

function gitError(r: { notRepo: boolean; message: string }): string {
  return r.notRepo ? '当前目录不是 Git 仓库' : r.message
}

/** 扁平读取一棵 tree（递归展开目录）。返回 null = tree 不存在或仓库不可用。 */
export async function listTreeEntries(cwd: string, treeSha: string): Promise<TreeEntry[] | null> {
  if (!/^[0-9a-f]{4,64}$/i.test(treeSha)) return null
  const r = await gitExecBinary(cwd, ['ls-tree', '-r', '-z', '-l', treeSha], {
    timeout: 10000,
    maxBuffer: 8 * 1024 * 1024,
  })
  if (!r.ok) return null
  return parseLsTreeOutput(r.stdout.toString('utf-8'))
}

/** 对比两棵 tree：before/after 任一不可读即失败。 */
export async function diffTrees(cwd: string, beforeSha: string, afterSha: string): Promise<SnapshotDiffResult> {
  const before = await listTreeEntries(cwd, beforeSha)
  if (!before) return { ok: false, error: `无法读取基准快照 tree（${beforeSha.slice(0, 8)}）` }
  const after = await listTreeEntries(cwd, afterSha)
  if (!after) return { ok: false, error: `无法读取目标快照 tree（${afterSha.slice(0, 8)}）` }
  const entries = diffTreeEntries(before, after)
  return { ok: true, entries: entries.slice(0, MAX_DIFF_ENTRIES) }
}

/** blob 原始字节读取（审查修复）：cat-file 必须走 buffer——utf-8 解码会把二进制腐蚀成 U+FFFD。 */
async function readBlobBytes(
  cwd: string,
  treeSha: string,
  safeRelPath: string,
): Promise<{ ok: true; bytes: Buffer } | { ok: false; error: string }> {
  const spec = `${treeSha}:${safeRelPath}`
  const r = await gitExecBinary(cwd, ['cat-file', 'blob', spec], {
    timeout: 10000,
    maxBuffer: MAX_BLOB_BYTES + 1024,
  })
  if (!r.ok) return { ok: false, error: r.message === '当前目录不是 Git 仓库' ? r.message : '文件不存在于该快照' }
  return { ok: true, bytes: r.stdout }
}

/** 文本启发式：前 8K 无 NUL 视为文本（与 git diff 的判定同款）。 */
function looksLikeText(bytes: Buffer): boolean {
  return !bytes.subarray(0, 8192).includes(0)
}

/** 读取 tree 内单个 blob 的文本内容；二进制拒绝预览、超限截断标记。 */
export async function readFileAtTree(cwd: string, treeSha: string, relPath: string): Promise<SnapshotFileResult> {
  const safe = safeWorktreeRelPath(relPath)
  if (!safe) return { ok: false, error: '非法路径' }
  if (!/^[0-9a-f]{4,64}$/i.test(treeSha)) return { ok: false, error: '非法 tree SHA' }
  const r = await readBlobBytes(cwd, treeSha, safe)
  if (!r.ok) return { ok: false, error: r.error }
  const truncated = r.bytes.length >= MAX_BLOB_BYTES
  const bytes = truncated ? r.bytes.subarray(0, MAX_BLOB_BYTES) : r.bytes
  // 二进制不做文本预览——utf-8 强转会显示乱码且暗示可恢复，实际恢复也必须是字节级的
  if (!looksLikeText(bytes)) return { ok: false, error: '二进制文件不支持文本预览（还原不受影响）' }
  return { ok: true, path: safe, content: bytes.toString('utf-8'), truncated }
}

/**
 * 按路径还原：把 tree 中某文件的 blob 写回工作区（不动 index/HEAD，不产生提交）。
 * 安全：路径校验 + 写入目标必须落在 cwd 内。
 */
export async function restoreFileFromTree(
  cwd: string,
  treeSha: string,
  relPath: string,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const safe = safeWorktreeRelPath(relPath)
  if (!safe) return { ok: false, error: '非法路径' }
  // 审查修复：还原必须字节级——文本路径的 utf-8 往返会损坏二进制，截断内容写盘会静默破坏用户文件
  const read = await readBlobBytes(cwd, treeSha, safe)
  if (!read.ok) return { ok: false, error: read.error }
  const abs = normalize(join(cwd, safe))
  const cwdNorm = normalize(cwd)
  if (!abs.startsWith(cwdNorm + sep) && abs !== cwdNorm) return { ok: false, error: '路径逃逸工作区' }
  try {
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, read.bytes)
    return { ok: true, path: safe }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message.slice(0, 300) : '写入失败' }
  }
}
