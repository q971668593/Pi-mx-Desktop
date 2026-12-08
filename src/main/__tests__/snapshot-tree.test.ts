import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync, readFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../config-store', () => ({
  configStore: {
    get: vi.fn(() => undefined),
  },
}))

import {
  parseLsTreeOutput,
  indexEntriesByPath,
  diffTreeEntries,
  safeWorktreeRelPath,
  listTreeEntries,
  diffTrees,
  readFileAtTree,
  restoreFileFromTree,
  type TreeEntry,
} from '../snapshot-tree'

const tempDirs: string[] = []

function git(dir: string, args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/** 真实仓库 + 至少一个提交；返回目录。模拟 pi-rewind 检查点对象库（tree 永久驻留 .git/objects）。 */
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pi-desktop-snap-'))
  tempDirs.push(dir)
  git(dir, ['init', '-q'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'user.name', 'test'])
  writeFileSync(join(dir, 'a.txt'), 'hello\n')
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'src', 'b.ts'), 'export const x = 1\n')
  git(dir, ['add', '.'])
  git(dir, ['commit', '-q', '-m', 'init'])
  return dir
}

function treeShaOfHead(dir: string): string {
  return git(dir, ['rev-parse', 'HEAD^{tree}']).trim()
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// 纯函数：parseLsTreeOutput

describe('parseLsTreeOutput', () => {
  it('parses NUL-separated records with sizes', async () => {
    const raw = ['100644 blob abc123 12\ta.txt', '100644 blob def456 30\tsrc/b.ts', ''].join('\0')
    const entries = parseLsTreeOutput(raw)
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({ path: 'a.txt', type: 'blob', sha: 'abc123', size: 12 })
    expect(entries[1]).toMatchObject({ path: 'src/b.ts', size: 30 })
  })

  it('handles tree entries (size dash) and empty input', async () => {
    const raw = ['040000 tree aaa111 -\tsrc', ''].join('\0')
    const entries = parseLsTreeOutput(raw)
    expect(entries[0].type).toBe('tree')
    expect(entries[0].size).toBeUndefined()
    expect(parseLsTreeOutput('')).toEqual([])
  })

  it('skips malformed records without throwing', async () => {
    const raw = ['garbage', '', 'no-tab-here', '100644 blob ok123 5\tfine.txt', ''].join('\0')
    const entries = parseLsTreeOutput(raw)
    expect(entries).toHaveLength(1)
    expect(entries[0].path).toBe('fine.txt')
  })

  it('keeps paths containing spaces intact', async () => {
    const raw = ['100644 blob aaa 4\tmy file.txt', ''].join('\0')
    expect(parseLsTreeOutput(raw)[0].path).toBe('my file.txt')
  })
})

// ---------------------------------------------------------------------------
// 纯函数：diffTreeEntries

function blob(path: string, sha: string, size?: number): TreeEntry {
  return { path, mode: '100644', type: 'blob', sha, size }
}

describe('diffTreeEntries', () => {
  it('reports added / deleted / modified and ignores unchanged', async () => {
    const before = [blob('keep.txt', 'same'), blob('mod.txt', 'old'), blob('del.txt', 'gone')]
    const after = [blob('keep.txt', 'same'), blob('mod.txt', 'new'), blob('add.txt', 'fresh')]
    const diff = diffTreeEntries(before, after)
    expect(diff).toEqual([
      { path: 'add.txt', status: 'added', shaAfter: 'fresh', sizeAfter: undefined },
      { path: 'del.txt', status: 'deleted', shaBefore: 'gone', sizeBefore: undefined },
      { path: 'mod.txt', status: 'modified', shaBefore: 'old', shaAfter: 'new', sizeBefore: undefined, sizeAfter: undefined },
    ])
  })

  it('is empty when both trees are identical', async () => {
    const t = [blob('a', '1'), blob('b', '2')]
    expect(diffTreeEntries(t, t)).toEqual([])
  })

  it('ignores tree (directory) entries', async () => {
    const before: TreeEntry[] = [{ path: 'src', mode: '040000', type: 'tree', sha: 't1' }]
    const after: TreeEntry[] = []
    expect(diffTreeEntries(before, after)).toEqual([])
  })

  it('sorts output by path for stable assertions', async () => {
    const diff = diffTreeEntries([], [blob('z.txt', '1'), blob('a.txt', '2'), blob('m.txt', '3')])
    expect(diff.map((d) => d.path)).toEqual(['a.txt', 'm.txt', 'z.txt'])
  })
})

describe('indexEntriesByPath', () => {
  it('keeps only blobs keyed by path', async () => {
    const map = indexEntriesByPath([
      blob('a.txt', '1'),
      { path: 'dir', mode: '040000', type: 'tree', sha: 'x' },
    ])
    expect(map.size).toBe(1)
    expect(map.get('a.txt')?.sha).toBe('1')
  })
})

// ---------------------------------------------------------------------------
// 纯函数：safeWorktreeRelPath

describe('safeWorktreeRelPath', () => {
  const cases: Array<[string, string | null]> = [
    ['src/a.ts', 'src/a.ts'],
    ['a.txt', 'a.txt'],
    ['./a.txt', 'a.txt'],
    ['../evil.txt', null],
    ['src/../../evil.txt', null],
    ['..\\evil.txt', null],
    ['/abs/path.txt', null],
    ['C:/win/evil.txt', null],
    ['\\\\server\\share', null],
    ['', null],
    ['a\0b.txt', null],
    ['deep/nested/dir/file.ts', 'deep/nested/dir/file.ts'],
  ]
  it.each(cases)('%s → %s', (input, expected) => {
    expect(safeWorktreeRelPath(input)).toBe(expected)
  })
})

// ---------------------------------------------------------------------------
// 集成：真实 git 仓库

describe('snapshot-tree integration (real git)', () => {
  function makeTwoSnapshots() {
    const dir = makeRepo()
    const shaBefore = treeShaOfHead(dir)
    // 第二个状态：改 a.txt、删 src/b.ts、新增 c.txt
    writeFileSync(join(dir, 'a.txt'), 'hello\nworld\n')
    rmSync(join(dir, 'src', 'b.ts'))
    writeFileSync(join(dir, 'c.txt'), 'new file\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-q', '-m', 'second'])
    const shaAfter = treeShaOfHead(dir)
    return { dir, shaBefore, shaAfter }
  }

  it('listTreeEntries reads a real tree recursively', async () => {
    const dir = makeRepo()
    const entries = await listTreeEntries(dir, treeShaOfHead(dir))
    expect(entries).not.toBeNull()
    const paths = entries!.map((e) => e.path).sort()
    expect(paths).toEqual(['a.txt', 'src/b.ts'])
    expect(entries!.every((e) => e.type === 'blob')).toBe(true)
    expect(entries!.find((e) => e.path === 'a.txt')!.size).toBe(6)
  })

  it('listTreeEntries returns null for bad sha or non-repo', async () => {
    const dir = makeRepo()
    expect(await listTreeEntries(dir, 'zzzz')).toBeNull()
    expect(await listTreeEntries(dir, '0'.repeat(40))).toBeNull()
    const plain = mkdtempSync(join(tmpdir(), 'pi-desktop-plain-'))
    tempDirs.push(plain)
    expect(await listTreeEntries(plain, '0'.repeat(40))).toBeNull()
  })

  it('diffTrees reports cross-commit changes correctly', async () => {
    const { dir, shaBefore, shaAfter } = makeTwoSnapshots()
    const result = await diffTrees(dir, shaBefore, shaAfter)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const byPath = new Map(result.entries.map((e) => [e.path, e.status]))
    expect(byPath.get('a.txt')).toBe('modified')
    expect(byPath.get('src/b.ts')).toBe('deleted')
    expect(byPath.get('c.txt')).toBe('added')
    expect(result.entries).toHaveLength(3)
  })

  it('diffTrees fails clearly when a tree is unreadable', async () => {
    const dir = makeRepo()
    const result = await diffTrees(dir, 'zzzz', treeShaOfHead(dir))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('基准快照')
  })

  it('readFileAtTree returns historical content even after working tree changed', async () => {
    const { dir, shaBefore } = makeTwoSnapshots()
    // 工作区里 a.txt 已是 'hello\nworld\n'，但快照里还是 'hello\n'
    const r = await readFileAtTree(dir, shaBefore, 'a.txt')
    expect(r).toMatchObject({ ok: true, content: 'hello\n', truncated: false })
  })

  it('readFileAtTree reads nested paths and rejects escapes', async () => {
    const dir = makeRepo()
    const sha = treeShaOfHead(dir)
    const r = await readFileAtTree(dir, sha, 'src/b.ts')
    expect(r).toMatchObject({ ok: true, content: 'export const x = 1\n' })
    expect(await readFileAtTree(dir, sha, '../secret')).toMatchObject({ ok: false, error: '非法路径' })
    expect((await readFileAtTree(dir, sha, 'nonexistent.txt')).ok).toBe(false)
  })

  it('restoreFileFromTree writes blob back into worktree without touching index', async () => {
    const { dir, shaBefore } = makeTwoSnapshots()
    // 工作区 a.txt 当前是两行版本；从 before 快照还原单行版本
    const res = await restoreFileFromTree(dir, shaBefore, 'a.txt')
    expect(res).toEqual({ ok: true, path: 'a.txt' })
    expect(readFileSync(join(dir, 'a.txt'), 'utf-8')).toBe('hello\n')
    // index/HEAD 不动：git status 应显示 a.txt 被修改（而非 clean）
    const status = git(dir, ['status', '--porcelain'])
    expect(status).toContain('a.txt')
  })

  it('restoreFileFromTree restores a deleted file including parent dirs', async () => {
    const { dir, shaBefore } = makeTwoSnapshots()
    const res = await restoreFileFromTree(dir, shaBefore, 'src/b.ts')
    expect(res).toEqual({ ok: true, path: 'src/b.ts' })
    expect(readFileSync(join(dir, 'src', 'b.ts'), 'utf-8')).toBe('export const x = 1\n')
  })

  it('restoreFileFromTree refuses escape and missing blob', async () => {
    const dir = makeRepo()
    const sha = treeShaOfHead(dir)
    expect((await restoreFileFromTree(dir, sha, '../evil')).ok).toBe(false)
    expect((await restoreFileFromTree(dir, sha, 'ghost.txt')).ok).toBe(false)
    expect((await restoreFileFromTree(dir, 'zzzz', 'a.txt')).ok).toBe(false)
  })
})

describe('审查回归：二进制字节级还原', () => {
  it('二进制 blob 还原后字节完全一致（utf-8 往返会腐蚀的非 ASCII 序列）', async () => {
    const repo = makeRepo()
    // 0xFF/0xFE/0x00 混合——utf-8 解码再编码必然损坏的代表样本
    const binaryBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x01, 0xc3, 0x28, 0x00])
    writeFileSync(join(repo, 'asset.bin'), binaryBytes)
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'binary'])
    const treeSha = git(repo, ['rev-parse', 'HEAD^{tree}']).trim()

    writeFileSync(join(repo, 'asset.bin'), Buffer.from([0x00]))
    const result = await restoreFileFromTree(repo, treeSha, 'asset.bin')
    expect(result.ok).toBe(true)
    const restored = readFileSync(join(repo, 'asset.bin'))
    expect(Buffer.compare(restored, binaryBytes)).toBe(0)
  })

  it('二进制文件文本预览被拒绝但提示还原不受影响', async () => {
    const repo = makeRepo()
    writeFileSync(join(repo, 'asset.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]))
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'binary'])
    const treeSha = git(repo, ['rev-parse', 'HEAD^{tree}']).trim()
    const preview = await readFileAtTree(repo, treeSha, 'asset.bin')
    expect(preview.ok).toBe(false)
    if (!preview.ok) expect(preview.error).toContain('二进制')
  })

  it('纯文本无 NUL 文件文本预览不受影响', async () => {
    const repo = makeRepo()
    writeFileSync(join(repo, 'note.txt'), 'hello world\n第二行')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'text'])
    const treeSha = git(repo, ['rev-parse', 'HEAD^{tree}']).trim()
    const preview = await readFileAtTree(repo, treeSha, 'note.txt')
    expect(preview.ok).toBe(true)
    if (preview.ok) expect(preview.content).toBe('hello world\n第二行')
  })
})
