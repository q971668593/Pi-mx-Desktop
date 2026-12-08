import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./wsl/runtime-config', () => ({ getAgentRuntimeConfig: () => ({ mode: 'host', distro: null }) }))

import { createGitWorktree, mergeWorktreeBranchIntoMain, removeGitWorktree } from './git-worktree-ops'

let root: string
let main: string
function git(cwd: string, args: string[]) {
  return execFileSync('git', ['-c', `core.hooksPath=${join(root, 'no-hooks')}`, ...args], {
    cwd, encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x.invalid' },
  })
}
const commitEmpty = (cwd: string, msg: string) => git(cwd, ['commit', '--allow-empty', '-m', msg])

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'pi-worktree-merge-')))
  main = join(root, 'main')
  git(root, ['init', '-b', 'main', main])
  commitEmpty(main, 'base')
})

afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }) })

describe('mergeWorktreeBranchIntoMain', () => {
  it('分身提交能合进主分支并返回分支名', async () => {
    const created = await createGitWorktree(main, 'feature/merge-ok')
    expect(created.ok).toBe(true)
    if (!created.ok) return
    await writeFile(join(created.path, 'a.txt'), 'hi')
    git(created.path, ['add', 'a.txt'])
    git(created.path, ['commit', '-m', 'add a'])
    const res = await mergeWorktreeBranchIntoMain(main, created.path, 'feature/merge-ok')
    expect(res).toMatchObject({ ok: true, mainBranch: 'main', mergedBranch: 'feature/merge-ok' })
    expect(git(main, ['log', '--oneline', '--all'])).toContain('add a')
  })

  it('主工作区脏时拒绝且不动分支', async () => {
    const created = await createGitWorktree(main, 'feature/merge-dirty-main')
    expect(created.ok).toBe(true)
    if (!created.ok) return
    await writeFile(join(main, 'dirty.txt'), 'x')
    const res = await mergeWorktreeBranchIntoMain(main, created.path, 'feature/merge-dirty-main')
    expect(res.ok).toBe(false)
    await rm(join(main, 'dirty.txt'), { force: true })
  })

  it('分身脏时拒绝（未提交内容合并不进来）', async () => {
    const created = await createGitWorktree(main, 'feature/merge-dirty-src')
    expect(created.ok).toBe(true)
    if (!created.ok) return
    await writeFile(join(created.path, 'uncommitted.txt'), 'y')
    const res = await mergeWorktreeBranchIntoMain(main, created.path, 'feature/merge-dirty-src')
    expect(res.ok).toBe(false)
    await rm(join(created.path, 'uncommitted.txt'), { force: true })
  })

  it('冲突时自动 abort主分支保持干净', async () => {
    const created = await createGitWorktree(main, 'feature/merge-conflict')
    expect(created.ok).toBe(true)
    if (!created.ok) return
    await writeFile(join(created.path, 'c.txt'), 'theirs')
    git(created.path, ['add', 'c.txt'])
    git(created.path, ['commit', '-m', 'theirs c'])
    await writeFile(join(main, 'c.txt'), 'ours')
    git(main, ['add', 'c.txt'])
    git(main, ['commit', '-m', 'ours c'])
    const res = await mergeWorktreeBranchIntoMain(main, created.path, 'feature/merge-conflict')
    expect(res.ok).toBe(false)
    // abort 后无 MERGE_HEAD、无半截状态
    expect(git(main, ['status', '--porcelain']).trim()).toBe('')
  })

  it('同名分支与空分支名直接拒绝', async () => {
    expect(await mergeWorktreeBranchIntoMain(main, main, 'main')).toMatchObject({ ok: false })
    expect(await mergeWorktreeBranchIntoMain(main, main, '  ')).toMatchObject({ ok: false })
  })
})

describe('removeGitWorktree fallback cleanup', () => {
  it('目录里有 junction 残留也能删干净且不伤链接目标', async () => {
    const created = await createGitWorktree(main, 'feature/rm-junction')
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const target = join(root, 'link-target')
    await mkdir(target)
    await writeFile(join(target, 'keep.txt'), 'do not touch')
    await symlink(target, join(created.path, 'node_modules'), 'junction')
    const res = await removeGitWorktree(main, created.path)
    expect(res.ok).toBe(true)
    await expect(stat(created.path)).rejects.toThrow()
    // 链接目标完好无损
    expect(await readFile(join(target, 'keep.txt'), 'utf8')).toBe('do not touch')
  })
})
