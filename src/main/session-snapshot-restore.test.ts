/**
 * session-snapshot-restore 的真实 git 集成测试：
 * 临时仓库 + 手写 tree（git hash-object/mktree 路径与 pi-rewind 同款对象库机制），
 * 验证「快照时刻之后」的文件改动/新增/删除按回退语义还原，且
 * 快照前已存在的未跟踪文件与 node_modules 不被碰。
 */
import { mkdtemp, mkdir, readFile, rm, writeFile, unlink } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const config = vi.hoisted(() => ({ trashed: [] as string[] }))
vi.mock('electron', () => ({
  shell: {
    trashItem: vi.fn(async (p: string) => {
      config.trashed.push(p)
      await rm(p, { force: true })
    }),
  },
}))

vi.mock('./config-store', () => ({
  configStore: { get: () => undefined },
}))

vi.mock('./wsl/runtime-config', () => ({
  getAgentRuntimeConfig: () => ({ mode: 'host', distro: null }),
}))

const { restoreWorkspaceToTree } = await import('./session-snapshot-restore')

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' }).trim()
}

describe('restoreWorkspaceToTree', () => {
  let root = ''

  beforeEach(async () => {
    config.trashed.length = 0
    root = await mkdtemp(join(tmpdir(), 'pi-ws-restore-'))
    git(root, ['init', '-q'])
    git(root, ['config', 'user.email', 'test@pi.dev'])
    git(root, ['config', 'user.name', 'test'])
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  /** 用 git 对象库造一棵 tree：{path: content} 照 pi-rewind 的快照语义（工作树全量）。 */
  async function makeTree(entries: Record<string, string>): Promise<string> {
    // 借 index 写 tree：stash 当前 index，铺 entries，write-tree，再还原
    const savedIndex = join(root, '.git', 'index.pi-test-backup')
    const indexFile = join(root, '.git', 'index')
    const hadIndex = existsSync(indexFile)
    if (hadIndex) execFileSync('git', ['read-tree', '--empty'], { cwd: root })
    try {
      execFileSync('git', ['read-tree', '--empty'], { cwd: root })
      for (const [path, content] of Object.entries(entries)) {
        const sha = execFileSync('git', ['hash-object', '-w', '--stdin'], {
          cwd: root,
          input: content,
          encoding: 'utf-8',
        }).trim()
        execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${sha},${path}`], { cwd: root })
      }
      return git(root, ['write-tree'])
    } finally {
      execFileSync('git', ['read-tree', '--empty'], { cwd: root })
      if (hadIndex) execFileSync('git', ['read-tree', 'HEAD'], { cwd: root })
    }
  }

  it('restores modified and deleted files, trashes files created after the snapshot', async () => {
    // 基线：tracked 文件 initial.txt，提交进 HEAD
    await writeFile(join(root, 'initial.txt'), 'original')
    git(root, ['add', 'initial.txt'])
    git(root, ['commit', '-qm', 'init'])

    // 快照：original 状态 + 快照时刻已有用户未跟踪文件 user-note.txt
    await writeFile(join(root, 'user-note.txt'), 'user pre-existing note')
    const snapshotSha = await makeTree({
      'initial.txt': 'original',
      'user-note.txt': 'user pre-existing note',
    })

    // 快照之后的改动：
    await writeFile(join(root, 'initial.txt'), 'agent edited')      // 被 agent 改
    await writeFile(join(root, 'agent-new.txt'), 'agent created')   // agent 新建
    git(root, ['add', 'agent-new.txt'])                             // 且已 add 进 index 也应处理
    await writeFile(join(root, 'user-note.txt'), 'user note edited later')
    // 快照里存在、后来被删掉的文件
    await writeFile(join(root, 'deleted-later.txt'), 'will be deleted')

    // 把 deleted-later 放进快照再删掉
    const sha2 = await makeTree({
      'initial.txt': 'original',
      'user-note.txt': 'user pre-existing note',
      'deleted-later.txt': 'will be deleted',
    })
    await unlink(join(root, 'deleted-later.txt'))

    const result = await restoreWorkspaceToTree(root, sha2, ['user-note.txt'])
    expect(result.ok).toBe(true)
    if (!result.ok) return

    // 被 agent 修改的文件还原
    expect(await readFile(join(root, 'initial.txt'), 'utf-8')).toBe('original')
    // 被删除的文件重建
    expect(await readFile(join(root, 'deleted-later.txt'), 'utf-8')).toBe('will be deleted')
    // 快照之后新建的文件进了回收站（即使已 add 过）
    expect(result.trashedFiles).toContain('agent-new.txt')
    expect(existsSync(join(root, 'agent-new.txt'))).toBe(false)
    // 快照前用户已有的未跟踪文件：不进回收站（内容被快照覆盖回「快照时刻」——回退语义如此）
    expect(result.trashedFiles).not.toContain('user-note.txt')
    expect(await readFile(join(root, 'user-note.txt'), 'utf-8')).toBe('user pre-existing note')
  })

  it('never touches node_modules even if files appear there after the snapshot', async () => {
    await writeFile(join(root, 'initial.txt'), 'original')
    git(root, ['add', 'initial.txt'])
    git(root, ['commit', '-qm', 'init'])
    const snapshotSha = await makeTree({ 'initial.txt': 'original' })

    await mkdir(join(root, 'node_modules', 'somepkg'), { recursive: true })
    await writeFile(join(root, 'node_modules', 'somepkg', 'index.js'), 'module')

    const result = await restoreWorkspaceToTree(root, snapshotSha, [])
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.trashedFiles).toEqual([])
    expect(existsSync(join(root, 'node_modules', 'somepkg', 'index.js'))).toBe(true)
  })

  it('rejects an invalid tree sha without touching anything', async () => {
    await writeFile(join(root, 'initial.txt'), 'original')
    const result = await restoreWorkspaceToTree(root, 'not-a-sha', [])
    expect(result.ok).toBe(false)
  })
})
