import { mkdir, readdir, rm, rmdir } from 'fs/promises'
import { basename, dirname, join } from 'path'
import { workspacePathKey, workspacePathsEqual } from '@shared/workspace-path'
import { gitExec } from './git-workspace'
import { listGitWorktrees } from './git-worktrees'

/**
 * 仓库级串行队列：工作团队的派发和 Worktrees 面板共用同一把锁，
 * 并行创建/删除 worktree 不会在 .git/config.lock 上撞车。
 * （上游吸收；锁是进程内异步队列，跨进程仍由 git 自身 lock 兜底。）
 */
const repoWorktreeQueues = new Map<string, Promise<unknown>>()

export async function withRepoWorktreeLock<T>(repoPath: string, task: () => Promise<T>): Promise<T> {
  const key = workspacePathKey(repoPath) || repoPath.toLowerCase()
  const prev = repoWorktreeQueues.get(key) ?? Promise.resolve()
  const run = prev.catch(() => undefined).then(task)
  const tracked = run.finally(() => {
    if (repoWorktreeQueues.get(key) === tracked) {
      repoWorktreeQueues.delete(key)
    }
  })
  repoWorktreeQueues.set(key, tracked)
  return run
}

function firstErrorLine(stderr: string, stdout: string, fallback: string): string {
  const raw = (stderr || stdout || '').trim()
  return raw.split(/\r?\n/).find((l) => l.trim())?.trim() || fallback
}

export interface CreateGitWorktreeOptions {
  /** 新分支的基准（本地分支名或 commit）；缺省为当前 HEAD。 */
  baseBranch?: string | null
  /** 优先从 origin 的对应分支起步（先 fetch，失败时回退本地基准）。 */
  fromOrigin?: boolean
  /** 检出 GitHub PR：直接 fetch refs/pull/<N>/head，外部 fork 的 PR 也能落地。 */
  pullRequestNumber?: number | null
}

export async function createGitWorktree(
  cwd: string,
  branchInput: string,
  options?: CreateGitWorktreeOptions,
): Promise<{ ok: true; path: string; branch: string; baseRef?: string } | { ok: false; error: string }> {
  const branch = branchInput.trim()
  if (!branch) return { ok: false, error: 'Branch name is required' }
  const listing = await listGitWorktrees(cwd)
  if (!listing.ok || !listing.repositoryPath) {
    return { ok: false, error: listing.error || 'Not a Git repository' }
  }
  const repoPath = listing.repositoryPath

  return withRepoWorktreeLock(repoPath, async () => {
    const check = await gitExec(repoPath, ['check-ref-format', '--branch', branch], { timeout: 5000 })
    if (check.status !== 0) {
      return { ok: false, error: firstErrorLine(check.stderr, check.stdout, 'Invalid branch name') }
    }
    const folderSlug = branch.replace(/[\\/:\s*?"<>|]+/g, '-').replace(/^-+|-+$/g, '') || 'worktree'
    const repoName = basename(repoPath.replace(/[\\/]+$/, '')) || 'repo'
    const worktreesRoot = join(dirname(repoPath.replace(/[\\/]+$/, '')), `${repoName}.worktrees`)
    const targetPath = join(worktreesRoot, folderSlug)
    await mkdir(worktreesRoot, { recursive: true })

    // 检出 GitHub PR：已存在的同名分支 worktree 直接复用；否则 fetch PR head 后再 add。
    // fetch 不带强制 refspec：本地分支只能快进，分叉时 fetch 失败则沿用原分支。
    if (options?.pullRequestNumber && options.pullRequestNumber > 0) {
      const existingTree = listing.trees.find((tree) => tree.branch === branch)
      if (existingTree) {
        return { ok: true as const, path: existingTree.path, branch, baseRef: `pull/${options.pullRequestNumber}/head` }
      }
      const prFetch = await gitExec(
        repoPath,
        ['fetch', '--quiet', 'origin', `refs/pull/${options.pullRequestNumber}/head:refs/heads/${branch}`],
        { timeout: 20000 },
      ).catch(() => ({ status: 1, stdout: '', stderr: '' }))
      if (prFetch.status === 0) {
        const res = await gitExec(repoPath, ['worktree', 'add', targetPath, branch], { timeout: 30000 })
        if (res.status === 0) {
          return { ok: true as const, path: targetPath, branch, baseRef: `pull/${options.pullRequestNumber}/head` }
        }
      }
    }

    const exists = await gitExec(repoPath, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { timeout: 5000 })
    if (exists.status === 0) {
      const res = await gitExec(repoPath, ['worktree', 'add', targetPath, branch], { timeout: 30000 })
      if (res.status !== 0) {
        return { ok: false as const, error: firstErrorLine(res.stderr, res.stdout, 'git worktree add failed') }
      }
      return { ok: true as const, path: targetPath, branch }
    }

    // 解析可选基准分支：fromOrigin 优先用远端（fetch 失败静默回退），否则本地 ref。
    const requestedBase = options?.baseBranch?.trim() || ''
    let startPoint: string | undefined
    if (options?.fromOrigin) {
      const remoteTarget = requestedBase.replace(/^origin\//, '')
      if (remoteTarget) {
        await gitExec(repoPath, ['fetch', '--quiet', 'origin', remoteTarget], { timeout: 15000 }).catch(() => {})
        const remoteRef = await gitExec(repoPath, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${remoteTarget}`], { timeout: 5000 })
        if (remoteRef.status === 0) startPoint = `origin/${remoteTarget}`
      } else {
        await gitExec(repoPath, ['fetch', '--quiet', 'origin'], { timeout: 15000 }).catch(() => {})
        const originHead = await gitExec(repoPath, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { timeout: 5000 })
        if (originHead.status === 0 && originHead.stdout.trim()) {
          startPoint = originHead.stdout.trim()
        }
      }
    }
    if (!startPoint && requestedBase) {
      const refCheck = await gitExec(repoPath, ['rev-parse', '--verify', '--quiet', requestedBase], { timeout: 5000 })
      if (refCheck.status === 0) startPoint = requestedBase
    }

    const args = startPoint
      ? ['worktree', 'add', '-b', branch, targetPath, startPoint]
      : ['worktree', 'add', '-b', branch, targetPath]
    const res = await gitExec(repoPath, args, { timeout: 30000 })
    if (res.status !== 0) {
      return { ok: false as const, error: firstErrorLine(res.stderr, res.stdout, 'git worktree add failed') }
    }
    return { ok: true as const, path: targetPath, branch, ...(startPoint ? { baseRef: startPoint } : {}) }
  })
}

/**
 * 把次级 worktree 的分支合并进主工作区当前分支（一键“合到主工作区”）。
 * 安全规则：主/分身任一有未提交改动就拒绝；合并不成自动 `merge --abort`，主分支不会留下半截冲突态。
 */
export async function mergeWorktreeBranchIntoMain(
  repoPath: string,
  worktreePath: string,
  branch: string,
): Promise<{ ok: true; mainBranch: string; mergedBranch: string } | { ok: false; error: string }> {
  const name = branch.trim()
  if (!name) return { ok: false, error: 'Branch name is required' }
  return withRepoWorktreeLock(repoPath, async () => {
    const cur = await gitExec(repoPath, ['branch', '--show-current'], { timeout: 5000 })
    const mainBranch = (cur.stdout || '').trim()
    if (cur.status !== 0 || !mainBranch) {
      return { ok: false, error: '主工作区当前不在任何分支上，无法合并' }
    }
    if (mainBranch === name) {
      return { ok: false, error: `分身分支与主工作区同为 ${name}，无需合并` }
    }
    const mainDirty = await gitExec(repoPath, ['status', '--porcelain'], { timeout: 5000 })
    if ((mainDirty.stdout || '').trim()) {
      return { ok: false, error: `主工作区（${mainBranch}）有未提交改动，先提交再合并` }
    }
    const srcDirty = await gitExec(worktreePath, ['status', '--porcelain'], { timeout: 5000 })
    if (srcDirty.status !== 0) {
      return { ok: false, error: '分身目录不可用（可能已被删除）' }
    }
    if ((srcDirty.stdout || '').trim()) {
      return { ok: false, error: `分身分支（${name}）有未提交改动，先提交再合并，未提交的内容合并不进来` }
    }
    const res = await gitExec(repoPath, ['merge', '--no-ff', '--no-edit', name], { timeout: 60000 })
    if (res.status !== 0) {
      await gitExec(repoPath, ['merge', '--abort'], { timeout: 15000 }).catch(() => {})
      return { ok: false, error: `合并冲突已自动回退：${firstErrorLine(res.stderr, res.stdout, 'git merge failed')}` }
    }
    return { ok: true as const, mainBranch, mergedBranch: name }
  })
}

export async function removeGitWorktree(
  cwd: string,
  worktreePath: string,
): Promise<{ ok: true; repositoryPath: string | null } | { ok: false; error: string }> {
  const listing = await listGitWorktrees(cwd)
  const repoPath = listing.repositoryPath || cwd
  if (workspacePathsEqual(repoPath, worktreePath)) {
    return { ok: false, error: 'Cannot delete the main worktree' }
  }
  return withRepoWorktreeLock(repoPath, async () => {
    const res = await gitExec(repoPath, ['worktree', 'remove', '--force', worktreePath], { timeout: 30000 })
    if (res.status !== 0) {
      return { ok: false, error: firstErrorLine(res.stderr, res.stdout, 'git worktree remove failed') }
    }
    // git 只删它认识的文件：目录里要是有 junction/残留链接（比如外面挂进来的
    // node_modules），注册信息清了但目录还在。此时亲手补刀——rm 只删链接本身，
    // 不会跟进去动目标目录；目录本来就没了时 force:true 是空操作。
    await rm(worktreePath, { recursive: true, force: true }).catch(() => {})
    await gitExec(repoPath, ['worktree', 'prune'], { timeout: 5000 }).catch(() => {})
    const parentDir = dirname(worktreePath.replace(/[\\/]+$/, ''))
    if (parentDir.endsWith('.worktrees')) {
      const entries = await readdir(parentDir).catch(() => ['non-empty'])
      if (entries.length === 0) await rmdir(parentDir).catch(() => {})
    }
    return { ok: true, repositoryPath: listing.repositoryPath }
  })
}
