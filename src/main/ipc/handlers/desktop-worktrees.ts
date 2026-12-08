/**
 * Worktrees 并行指挥台的 main 层 handler（上游吸收）。
 *
 * 与工作团队 2.0 的兼容设计：
 * - 面板只复用团队同一套原语（git-worktree-ops 的 create/remove + 仓库级串行锁），
 *   不另起第二套 worktree 逻辑；团队派发本来就是串行锁的参与者。
 * - isCleanIdle（一键清理闲置）额外排除「工作团队任务卡正在占用的 worktree」，
 *   杜绝面板清理把 Builder 的工地端掉。
 * - 派发后台会话用 workerManager.newSessionInBackground + sendPrompt，
 *   与团队 dispatchTeamTask 的会话启动路径一致（普通会话，不走团队角色/看板）。
 *
 * 注册（集成者）：在 src/main/index.ts 调用 registerDesktopWorktreesHandlers()。
 */
import { z } from 'zod'
import { registerHandlerWithSchema } from '../registry'
import { workspacePathsEqual } from '@shared/workspace-path'
import { configStore } from '../../config-store'
import { listGitWorktrees } from '../../git-worktrees'
import { workerManager } from '../../worker-manager'
import { readTeamSnapshot } from '../../team-board'

/** 工作区路径白名单（与 desktop-chrome.ts 相同口径）：只允许已打开/最近的项目。 */
function resolveKnownWorkspace(workspaceId: string): string {
  const known = [configStore.get('currentProject'), ...(configStore.get('recentProjects') || [])]
  return known.find((path) => workspacePathsEqual(path, workspaceId)) || workspaceId
}

/** 汇总工作团队任务卡占用中的 worktree 路径（小写集合，Windows 不区分大小写）。 */
function collectTeamOccupiedWorktrees(repoRoot: string): Set<string> {
  const occupied = new Set<string>()
  try {
    const snapshot = readTeamSnapshot(repoRoot)
    if (!snapshot.exists) return occupied
    const busy = new Set(['进行中', '待审查', '阻塞'])
    for (const task of snapshot.tasks) {
      if (task.worktreePath && busy.has(task.status)) {
        occupied.add(task.worktreePath.replace(/\\/g, '/').toLowerCase())
      }
    }
    // 派发记录里的活跃运行也算占用，哪怕卡片状态字段还没更新。
    for (const run of snapshot.runs) {
      if (run.worktreePath && (run.status === 'starting' || run.status === 'running')) {
        occupied.add(run.worktreePath.replace(/\\/g, '/').toLowerCase())
      }
    }
  } catch {
    // 没有看板或读取失败：不占用，不影响面板本身
  }
  return occupied
}

export function registerDesktopWorktreesHandlers(): void {
  // 富化 worktree 列表：脏文件数、ahead/behind、正在运行的会话、闲置可清理标记。
  registerHandlerWithSchema(
    'ipc:desktop.gitWorktreesDetail',
    z.object({ workspaceId: z.string().min(1) }),
    async ({ workspaceId }) => {
      const cwd = resolveKnownWorkspace(workspaceId)
      const listing = await listGitWorktrees(cwd)
      if (!listing.ok) return listing
      const rawHidden = configStore.get('hiddenWorktrees')
      const hidden = Array.isArray(rawHidden) ? rawHidden : []
      const visible = hidden.length
        ? listing.trees.filter((tree) => !hidden.some((h) => workspacePathsEqual(h, tree.path)))
        : listing.trees
      const repoRoot = listing.repositoryPath || cwd
      const teamOccupied = collectTeamOccupiedWorktrees(repoRoot)
      const { readBranchStatus } = await import('../../git-branches')
      const runtimeRows = workerManager.listSessionRuntime()
      const enriched = await Promise.all(
        visible.map(async (tree) => {
          const st = await readBranchStatus(tree.path).catch(() => null)
          const matchingRuntime = runtimeRows.filter((w) => workspacePathsEqual(w.cwd, tree.path))
          const runningRows = matchingRuntime.filter((w) => w.running)
          const dirtyCount = st?.dirty ?? 0
          const ahead = st?.ahead ?? 0
          const behind = st?.behind ?? 0
          const runningSessions = runningRows
            .filter((w) => w.sessionFile)
            .map((w) => ({
              sessionId: '',
              sessionFile: w.sessionFile || '',
            }))
          // 团队占用中的 worktree 永远不算「闲置可清理」。
          const occupiedByTeam = teamOccupied.has(tree.path.replace(/\\/g, '/').toLowerCase())
          return {
            ...tree,
            dirtyCount,
            ahead,
            behind,
            runningCount: runningRows.length,
            runningSessions,
            occupiedByTeam,
            isCleanIdle:
              !tree.isMain && !occupiedByTeam && runningRows.length === 0 && dirtyCount === 0 && ahead === 0,
          }
        }),
      )
      return { ...listing, trees: enriched }
    },
  )

  // 一键创建 worktree + 派发后台会话执行提示词（普通后台会话，不占用团队角色）。
  registerHandlerWithSchema(
    'ipc:desktop.launchWorktreeTask',
    z.object({
      workspaceId: z.string().min(1),
      branch: z.string().min(1),
      baseBranch: z.string().optional(),
      fromOrigin: z.boolean().optional(),
      prompt: z.string().min(1),
    }),
    async ({ workspaceId, branch, baseBranch, fromOrigin, prompt }) => {
      const cwd = resolveKnownWorkspace(workspaceId)
      const { createGitWorktree } = await import('../../git-worktree-ops')
      const created = await createGitWorktree(cwd, branch, { baseBranch, fromOrigin })
      if (!created.ok) return created
      if (typeof configStore.addRecentProject === 'function') {
        configStore.addRecentProject(created.path)
      }
      const sess = await workerManager.newSessionInBackground(created.path)
      if (!sess.sessionFile) {
        return { ok: false, error: '后台会话创建失败：没有拿到 sessionFile' }
      }
      void workerManager.sendPrompt(prompt, sess.sessionFile).catch((err) => {
        console.error('[worktree-launch] sendPrompt failed:', err)
      })
      return {
        ok: true,
        path: created.path,
        branch: created.branch,
        sessionId: sess.sessionId,
        sessionFile: sess.sessionFile,
      }
    },
  )

  // 增强版创建：支持基准分支 / origin 起步 / GitHub PR 检出。
  // 用新通道名而不是覆盖 desktop-chrome.ts 里已有的 desktop.createGitWorktree，
  // 避免改动既有文件（集成者可在整合时合并两通道）。
  registerHandlerWithSchema(
    'ipc:desktop.createGitWorktreeV2',
    z.object({
      workspaceId: z.string().min(1),
      branch: z.string().min(1),
      baseBranch: z.string().optional(),
      fromOrigin: z.boolean().optional(),
      pullRequestNumber: z.number().int().positive().optional(),
    }),
    async ({ workspaceId, branch, baseBranch, fromOrigin, pullRequestNumber }) => {
      const cwd = resolveKnownWorkspace(workspaceId)
      const { createGitWorktree } = await import('../../git-worktree-ops')
      const res = await createGitWorktree(cwd, branch, { baseBranch, fromOrigin, pullRequestNumber })
      if (res.ok && typeof configStore.addRecentProject === 'function') {
        configStore.addRecentProject(res.path)
      }
      return res
    },
  )

  // 一键“合到主工作区”：把次级 worktree 的分支合并进主工作区当前分支。
  // 主/分身任一脏就拒绝，冲突自动 abort，主分支不会留下半截状态。
  registerHandlerWithSchema(
    'ipc:desktop.mergeWorktreeIntoMain',
    z.object({
      workspaceId: z.string().min(1),
      worktreePath: z.string().min(1),
    }),
    async ({ workspaceId, worktreePath }) => {
      const cwd = resolveKnownWorkspace(workspaceId)
      const listing = await listGitWorktrees(cwd)
      if (!listing.ok || !listing.repositoryPath) return listing
      const tree = listing.trees.find((t) => workspacePathsEqual(t.path, worktreePath))
      if (!tree) return { ok: false, error: '找不到该 worktree（可能已被删除）' }
      if (tree.isMain) return { ok: false, error: '主工作区无需合并' }
      if (!tree.branch || tree.detached) return { ok: false, error: '游离 HEAD 的分身无法合并请先切到分支' }
      const { mergeWorktreeBranchIntoMain } = await import('../../git-worktree-ops')
      return mergeWorktreeBranchIntoMain(listing.repositoryPath, tree.path, tree.branch)
    },
  )
}
