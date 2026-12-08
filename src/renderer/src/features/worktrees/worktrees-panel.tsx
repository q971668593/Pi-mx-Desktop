/**
 * Worktrees 并行指挥台（上游吸收，本地化改造版）。
 *
 * 功能：一键创建并行 worktree（可指定基准分支/从 origin 起步）、
 * 可视化列表（脏文件/ahead/behind/运行中会话/闲置标记）、
 * 派发后台会话到 worktree、终端/文件夹/复制路径、一键清理闲置。
 *
 * 与工作团队 2.0 的关系：本面板只是可视化层，创建/删除底层走与团队完全相同的
 * git-worktree-ops 原语（含仓库级串行锁）；团队任务卡占用的 worktree 会被标记
 * 「团队占用」并排除出闲置清理，两套体系互不打架。
 */
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  CheckCircle2,
  Clock,
  FolderGit2,
  GitBranch,
  GitFork,
  Plus,
  RefreshCw,
  Trash2,
  Users,
  XCircle,
} from '@renderer/components/icons'
import type { GitWorktree } from '@shared/git-worktree'
import type { GitHubPullRequestSummary } from '@shared/github-status'
import { workspacePathsEqual } from '@shared/workspace-path'
import { AnimatedHeight } from '@renderer/components/ui/animated-height'
import { ipcClient, onGitWorkspaceChanged } from '@renderer/lib/ipc-client'
import { activateWorkspace } from '@renderer/lib/activate-workspace'
import { openTerminalTab } from '@renderer/features/terminal/terminal-drawer'
import { closeWorkspaceTerminals } from '@renderer/features/terminal/close-workspace-terminals'
import { useUIStore } from '@renderer/stores/ui-store'
import { slugifyWorktreeBranchFromPrompt } from '@renderer/stores/draft-worktree-store'
import { usePanelIntentStore } from '@renderer/stores/panel-intent-store'
import { SessionRunningPixelGrid } from '@renderer/features/workspace/session-running-pixel-grid'
import { cn } from '@renderer/lib/utils'

interface RunningSessionRef {
  sessionId: string
  sessionFile: string
}

interface EnrichedWorktree extends GitWorktree {
  dirtyCount: number
  ahead: number
  behind: number
  runningCount: number
  runningSessions?: RunningSessionRef[]
  /** 工作团队任务卡占用中（派发/进行中/待审查/阻塞），不允许按闲置清理。 */
  occupiedByTeam?: boolean
  isCleanIdle?: boolean
}

interface BranchRef {
  name: string
  remote: boolean
  current: boolean
}

type LaunchJob = {
  id: string
  branch: string
  stage: 'creating' | 'starting' | 'running' | 'failed'
  error?: string
}

export function WorktreesPanel() {
  const currentWorkspace = useUIStore((s) => s.currentWorkspace)
  const openCreateSignal = usePanelIntentStore((s) => s.openWorktreeCreateSignal)
  const openGitHubPr = usePanelIntentStore((s) => s.openGitHubPr)

  const [repoPath, setRepoPath] = useState<string | null>(null)
  const [trees, setTrees] = useState<EnrichedWorktree[]>([])
  const [prByBranch, setPrByBranch] = useState<Record<string, GitHubPullRequestSummary>>({})
  const [manualLoading, setManualLoading] = useState(false)
  const [initialLoaded, setInitialLoaded] = useState(false)
  const [notRepo, setNotRepo] = useState(false)

  const [createOpen, setCreateOpen] = useState(false)
  const [branchInput, setBranchInput] = useState('')
  const [baseBranch, setBaseBranch] = useState('')
  const [fromOrigin, setFromOrigin] = useState(false)
  const [taskPrompt, setTaskPrompt] = useState('')
  const [branches, setBranches] = useState<BranchRef[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [jobs, setJobs] = useState<LaunchJob[]>([])
  const [confirmRemovePath, setConfirmRemovePath] = useState<string | null>(null)
  const [removingPath, setRemovingPath] = useState<string | null>(null)
  const [mergingPath, setMergingPath] = useState<string | null>(null)
  const [confirmCleanAll, setConfirmCleanAll] = useState(false)
  const [cleaningAll, setCleaningAll] = useState(false)

  useEffect(() => {
    if (openCreateSignal > 0) setCreateOpen(true)
  }, [openCreateSignal])

  const loadWorktrees = useCallback(
    async (opts?: { showSpinner?: boolean }) => {
      if (!currentWorkspace) {
        setTrees([])
        setRepoPath(null)
        setNotRepo(false)
        setInitialLoaded(true)
        return
      }
      if (opts?.showSpinner) setManualLoading(true)
      try {
        const res = (await ipcClient.invoke('desktop.gitWorktreesDetail', {
          workspaceId: currentWorkspace,
        })) as {
          ok?: boolean
          repositoryPath?: string | null
          trees?: EnrichedWorktree[]
        }
        if (!res?.ok) {
          setNotRepo(true)
          setTrees([])
          setRepoPath(null)
        } else {
          setNotRepo(false)
          setRepoPath(res.repositoryPath ?? null)
          const list = res.trees ?? []
          setTrees(list)
          // 为非主分支懒加载严格匹配的 PR 徽章（main 进程内 45s 缓存）
          const nonMainBranches = list
            .filter((wt) => !wt.isMain && wt.branch)
            .map((wt) => ({ path: wt.path, branch: wt.branch! }))
            .slice(0, 6)
          if (nonMainBranches.length > 0) {
            void Promise.all(
              nonMainBranches.map(async (item) => {
                const prRes = (await ipcClient
                  .invoke('github.branchPr', { cwd: item.path, branch: item.branch })
                  .catch(() => null)) as { ok?: boolean; pr?: GitHubPullRequestSummary | null } | null
                return prRes?.ok && prRes.pr ? ([item.branch, prRes.pr] as const) : null
              }),
            ).then((pairs) => {
              const map: Record<string, GitHubPullRequestSummary> = {}
              for (const p of pairs) {
                if (p) map[p[0]] = p[1]
              }
              setPrByBranch(map)
            })
          } else {
            setPrByBranch({})
          }
        }
      } catch {
        setNotRepo(true)
        setTrees([])
      } finally {
        setInitialLoaded(true)
        if (opts?.showSpinner) setManualLoading(false)
      }
    },
    [currentWorkspace],
  )

  useEffect(() => {
    void loadWorktrees()
    if (!currentWorkspace) return
    const off = onGitWorkspaceChanged(() => void loadWorktrees())
    const onFocus = () => void loadWorktrees()
    window.addEventListener('focus', onFocus)
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && !document.hidden) void loadWorktrees()
    }, 15_000)
    return () => {
      off()
      window.removeEventListener('focus', onFocus)
      window.clearInterval(timer)
    }
  }, [currentWorkspace, loadWorktrees])

  useEffect(() => {
    if (!createOpen || !currentWorkspace) return
    void (
      ipcClient.invoke('git.branches', { cwd: currentWorkspace }) as Promise<{
        branches?: BranchRef[]
      }>
    )
      .then((res) => setBranches((res?.branches ?? []).filter((b) => !b.remote)))
      .catch(() => {})
  }, [createOpen, currentWorkspace])

  const handleLaunch = async () => {
    if (!currentWorkspace || submitting) return
    const prompt = taskPrompt.trim()
    const branch = branchInput.trim() || slugifyWorktreeBranchFromPrompt(prompt || 'parallel')
    const jobId = `wt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`

    setSubmitting(true)
    setJobs((prev) => [{ id: jobId, branch, stage: 'creating' }, ...prev.slice(0, 3)])
    try {
      if (prompt) {
        // 有任务描述：创建 worktree 并在其中派发后台会话执行。
        setJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, stage: 'starting' } : j)))
        const res = (await ipcClient.invoke('desktop.launchWorktreeTask', {
          workspaceId: currentWorkspace,
          branch,
          baseBranch: baseBranch || undefined,
          fromOrigin,
          prompt,
        })) as { ok?: boolean; path?: string; branch?: string; error?: string }
        if (!res?.ok) {
          const msg = res?.error || '创建 Worktree 失败'
          setJobs((prev) =>
            prev.map((j) => (j.id === jobId ? { ...j, stage: 'failed', error: msg } : j)),
          )
          toast.error(msg)
          return
        }
        setJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, stage: 'running' } : j)))
        setBranchInput('')
        setTaskPrompt('')
        toast.success(`已在后台开工：${res.branch || branch}`)
        void loadWorktrees()
        window.setTimeout(() => {
          setJobs((prev) => prev.filter((j) => j.id !== jobId))
        }, 4500)
      } else {
        // 无任务描述：只创建 worktree 并直接切入。
        const created = (await ipcClient.invoke('desktop.createGitWorktreeV2', {
          workspaceId: currentWorkspace,
          branch,
          baseBranch: baseBranch || undefined,
          fromOrigin,
        })) as { ok?: boolean; path?: string; branch?: string; error?: string }
        if (!created?.ok || !created.path) {
          const msg = created?.error || '创建 Worktree 失败'
          setJobs((prev) =>
            prev.map((j) => (j.id === jobId ? { ...j, stage: 'failed', error: msg } : j)),
          )
          toast.error(msg)
          return
        }
        setJobs((prev) => prev.filter((j) => j.id !== jobId))
        setBranchInput('')
        setCreateOpen(false)
        toast.success(`已创建 worktree：${created.branch || branch}`)
        await activateWorkspace(created.path, { preferHome: true })
        void loadWorktrees()
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setJobs((prev) =>
        prev.map((j) => (j.id === jobId ? { ...j, stage: 'failed', error: msg } : j)),
      )
      toast.error(msg)
    } finally {
      setSubmitting(false)
    }
  }

  const handleMergeIntoMain = async (tree: EnrichedWorktree) => {
    if (!currentWorkspace || tree.isMain || mergingPath) return
    setMergingPath(tree.path)
    try {
      const res = (await ipcClient.invoke('ipc:desktop.mergeWorktreeIntoMain', {
        workspaceId: currentWorkspace,
        worktreePath: tree.path,
      })) as { ok?: boolean; mainBranch?: string; mergedBranch?: string; error?: string }
      if (!res?.ok) {
        toast.error(res?.error || '合并失败')
        return
      }
      toast.success(`已把 ${res.mergedBranch} 合到 ${res.mainBranch}`)
      void loadWorktrees()
    } finally {
      setMergingPath(null)
    }
  }

  const handleRemove = async (tree: EnrichedWorktree) => {
    if (!currentWorkspace || tree.isMain) return
    setRemovingPath(tree.path)
    try {
      // 先停掉跑在这个 worktree 里的会话：目录马上就没了，不停它们就会一直报错。
      const running = tree.runningSessions ?? []
      if (running.length > 0) {
        await Promise.allSettled(
          running.map((rs) =>
            rs.sessionFile
              ? ipcClient.invoke('ipc:desktop.killWorker', { sessionFile: rs.sessionFile }).catch(() => {})
              : Promise.resolve(),
          ),
        )
      }
      // 再关掉归属这个 worktree 的终端：跟隐藏/移除项目同逻辑，删了就是不跑了。
      await closeWorkspaceTerminals([tree.path]).catch(() => {})
      const res = (await ipcClient.invoke('desktop.removeGitWorktree', {
        workspaceId: repoPath || currentWorkspace,
        worktreePath: tree.path,
      })) as { ok?: boolean; repositoryPath?: string | null; error?: string }
      if (!res?.ok) {
        toast.error(res?.error || '操作失败')
        return
      }
      setConfirmRemovePath(null)
      toast.success(`已清理 ${tree.branch || tree.path.split(/[\\/]/).pop()}`)
      if (workspacePathsEqual(currentWorkspace, tree.path) && (res.repositoryPath || repoPath)) {
        await activateWorkspace((res.repositoryPath || repoPath)!)
      }
      void loadWorktrees()
    } finally {
      setRemovingPath(null)
    }
  }

  const cleanIdleTrees = trees.filter(
    (wt) => wt.isCleanIdle && !workspacePathsEqual(currentWorkspace, wt.path),
  )

  const handleCleanAllIdle = async () => {
    if (cleaningAll || cleanIdleTrees.length === 0 || !currentWorkspace) return
    setCleaningAll(true)
    let removed = 0
    try {
      for (const wt of cleanIdleTrees) {
        const res = (await ipcClient.invoke('desktop.removeGitWorktree', {
          workspaceId: repoPath || currentWorkspace,
          worktreePath: wt.path,
        })) as { ok?: boolean }
        if (res?.ok) removed++
      }
      setConfirmCleanAll(false)
      if (removed > 0) {
        toast.success(`已清理 ${removed} 个闲置 worktree`)
        void loadWorktrees()
      }
    } finally {
      setCleaningAll(false)
    }
  }

  const totalRunning = trees.reduce((sum, item) => sum + item.runningCount, 0)

  return (
    <div data-pi-slot="worktrees-panel" className="flex h-full min-h-0 flex-col text-[12.5px]">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/55 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-[12.5px] font-semibold text-foreground">并行 Worktrees</span>
          {trees.length > 0 && (
            <span className="font-mono text-[11px] text-muted-foreground">{trees.length}</span>
          )}
          {totalRunning > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-hover)] px-2 py-0.5 text-[10.5px] text-foreground">
              <SessionRunningPixelGrid />
              <span>{totalRunning} 个后台会话</span>
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {cleanIdleTrees.length > 0 && (
            <button
              type="button"
              onClick={() => setConfirmCleanAll((v) => !v)}
              title={`一键清理 ${cleanIdleTrees.length} 个闲置 worktree（干净、无会话、无未合并提交、非团队占用）`}
              className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-[var(--bg-hover)] hover:text-foreground"
            >
              <Trash2 className="h-3 w-3" />
              <span>清理闲置 {cleanIdleTrees.length}</span>
            </button>
          )}
          {!notRepo && currentWorkspace && (
            <button
              type="button"
              onClick={() => setCreateOpen((v) => !v)}
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-colors',
                createOpen
                  ? 'bg-foreground text-background'
                  : 'text-foreground hover:bg-[var(--bg-hover)]',
              )}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadWorktrees({ showSpinner: true })}
            title="刷新"
            aria-label="刷新"
            className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-[var(--bg-hover)] hover:text-foreground"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', manualLoading && 'animate-spin')} />
          </button>
        </div>
      </div>

      {/* 批量清理闲置的内联确认条 */}
      <AnimatedHeight>
        {confirmCleanAll && cleanIdleTrees.length > 0 ? (
          <div className="flex items-center justify-between gap-2 border-b border-border/55 bg-[var(--bg-1)]/55 px-3 py-2 text-[11.5px]">
            <span className="text-foreground-secondary">
              确定清理 {cleanIdleTrees.length} 个闲置 worktree？（已排除团队占用与有改动的）
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setConfirmCleanAll(false)}
                className="rounded px-2 py-0.5 text-muted-foreground hover:bg-[var(--bg-hover)]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={cleaningAll}
                onClick={() => void handleCleanAllIdle()}
                className="rounded bg-foreground px-2.5 py-0.5 font-medium text-background hover:opacity-90 disabled:opacity-50"
              >
                {cleaningAll ? '清理中…' : '确认清理'}
              </button>
            </div>
          </div>
        ) : null}
      </AnimatedHeight>

      {/* 单列创建表单：窄侧栏下也不挤 */}
      <AnimatedHeight>
        {createOpen && !notRepo ? (
          <div className="border-b border-border/55 bg-[var(--bg-1)]/45 px-3 py-3">
            <div className="flex flex-col gap-2">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-muted-foreground">新分支名（留空自动起名）</span>
                <input
                  type="text"
                  value={branchInput}
                  onChange={(e) => setBranchInput(e.target.value)}
                  placeholder="feat/my-parallel-task"
                  className="h-7 w-full rounded-md border border-border/80 bg-background px-2 font-mono text-[11.5px] text-foreground outline-none focus:border-[var(--brand)]"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-muted-foreground">基准分支</span>
                <select
                  value={baseBranch}
                  onChange={(e) => setBaseBranch(e.target.value)}
                  className="h-7 w-full rounded-md border border-border/80 bg-background px-2 font-mono text-[11.5px] text-foreground outline-none focus:border-[var(--brand)]"
                >
                  <option value="">当前 HEAD</option>
                  {branches.map((b) => (
                    <option key={b.name} value={b.name}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-foreground-secondary">
                <input
                  type="checkbox"
                  checked={fromOrigin}
                  onChange={(e) => setFromOrigin(e.target.checked)}
                  className="accent-[var(--brand)]"
                />
                <span>从 origin 最新起步（先 fetch，失败回退本地）</span>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-muted-foreground">任务描述（可选，填了直接派发后台会话开工）</span>
                <textarea
                  rows={2}
                  value={taskPrompt}
                  onChange={(e) => setTaskPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault()
                      void handleLaunch()
                    }
                  }}
                  placeholder="例如：在这个 worktree 里重构登录模块，完成后自测"
                  className="resize-none rounded-md border border-border/80 bg-background px-2.5 py-1.5 text-[12px] leading-snug text-foreground outline-none focus:border-[var(--brand)]"
                />
              </label>

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[10.5px] text-muted-foreground">Ctrl/⌘+Enter 快速开工</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCreateOpen(false)}
                    className="h-7 rounded-md px-2.5 text-[11.5px] text-muted-foreground hover:bg-[var(--bg-hover)] hover:text-foreground"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleLaunch()}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md bg-foreground px-3 text-[11.5px] font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>
                      {submitting
                        ? '处理中…'
                        : taskPrompt.trim()
                          ? '创建并后台开工'
                          : '创建并打开'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </AnimatedHeight>

      {jobs.length > 0 && (
        <div className="flex shrink-0 flex-col gap-1 border-b border-border/50 px-3 py-2">
          {jobs.map((job) => (
            <div
              key={job.id}
              className="flex items-center justify-between gap-2 rounded-md bg-[var(--bg-1)] px-2.5 py-1.5 text-[11.5px]"
            >
              <div className="flex min-w-0 items-center gap-2">
                {job.stage !== 'failed' && <SessionRunningPixelGrid />}
                <span className="truncate font-mono text-foreground">{job.branch}</span>
              </div>
              <span
                className={cn(
                  'shrink-0 text-[11px]',
                  job.stage === 'failed' ? 'text-destructive' : 'text-muted-foreground',
                )}
              >
                {job.stage === 'creating'
                  ? '创建 worktree…'
                  : job.stage === 'starting'
                    ? '启动后台会话…'
                    : job.stage === 'running'
                      ? '已在后台运行'
                      : job.error || '操作失败'}
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {notRepo ? (
          <div className="px-3 py-8 text-center text-[12px] text-muted-foreground">
            当前工作区不是 Git 仓库
          </div>
        ) : !initialLoaded ? (
          <div className="flex flex-col gap-2 px-1 py-2">
            {[0, 1].map((i) => (
              <div key={i} className="h-14 animate-pulse rounded-lg bg-[var(--bg-hover)]/65" />
            ))}
          </div>
        ) : trees.length === 0 ? (
          <div className="px-3 py-8 text-center text-[12px] text-muted-foreground">
            还没有并行 worktree，点右上角「新建」开一个
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            {trees.map((tree) => {
              const isCurrent = workspacePathsEqual(currentWorkspace, tree.path)
              const folderName = tree.path.split(/[\\/]/).pop() || tree.path
              const branchLabel = tree.branch || folderName
              const confirming = confirmRemovePath === tree.path
              const matchedPr = tree.branch ? prByBranch[tree.branch] : undefined
              const runningSessions = tree.runningSessions ?? []

              return (
                <div
                  key={tree.path}
                  className={cn(
                    'group rounded-lg border px-2.5 py-2 transition-colors',
                    isCurrent
                      ? 'border-border/85 bg-[var(--bg-active)]/55'
                      : 'border-transparent hover:bg-[var(--bg-hover)]/65',
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={() => void activateWorkspace(tree.path)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      {tree.runningCount > 0 ? (
                        <SessionRunningPixelGrid />
                      ) : (
                        <span
                          className={cn(
                            'h-2 w-2 shrink-0 rounded-full',
                            isCurrent ? 'bg-[var(--brand)]' : 'bg-muted-foreground/35',
                          )}
                        />
                      )}
                      <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate font-mono text-[12.5px] font-medium text-foreground">
                        {branchLabel}
                      </span>
                      {tree.isMain && (
                        <span className="shrink-0 rounded bg-[var(--bg-2)] px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          主工作区
                        </span>
                      )}
                      {tree.occupiedByTeam && (
                        <span
                          title="工作团队任务卡正在使用这个 worktree，请勿清理"
                          className="inline-flex shrink-0 items-center gap-0.5 rounded bg-[var(--brand)]/10 px-1.5 py-0.5 text-[10px] text-[var(--brand)]"
                        >
                          <Users className="h-2.5 w-2.5" />
                          团队占用
                        </span>
                      )}
                      {tree.isCleanIdle && !isCurrent && (
                        <span className="shrink-0 rounded bg-[var(--bg-2)] px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          闲置
                        </span>
                      )}
                    </button>

                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-0.5 opacity-70 transition-opacity group-hover:opacity-100">
                      <button
                        type="button"
                        title="在这里开新对话"
                        onClick={() => void activateWorkspace(tree.path, { preferHome: true })}
                        className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-[var(--bg-hover)] hover:text-foreground"
                      >
                        新对话
                      </button>
                      <button
                        type="button"
                        title="在此目录打开终端"
                        onClick={() => void openTerminalTab(undefined, tree.path)}
                        className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-[var(--bg-hover)] hover:text-foreground"
                      >
                        终端
                      </button>
                      <button
                        type="button"
                        title="在文件夹中显示"
                        onClick={() => void ipcClient.invoke('shell.showItemInFolder', { path: tree.path }).catch(() => {})}
                        className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-[var(--bg-hover)] hover:text-foreground"
                      >
                        文件夹
                      </button>
                      <button
                        type="button"
                        title="复制路径"
                        onClick={() => {
                          void navigator.clipboard.writeText(tree.path)
                          toast.success('已复制路径')
                        }}
                        className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-[var(--bg-hover)] hover:text-foreground"
                      >
                        复制
                      </button>
                      {!isCurrent && (
                        <button
                          type="button"
                          title="进入这个 worktree"
                          onClick={() => void activateWorkspace(tree.path)}
                          className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-[var(--bg-hover)] hover:text-foreground"
                        >
                          进入
                        </button>
                      )}
                      {!tree.isMain && tree.branch && !tree.detached && (
                        <button
                          type="button"
                          title={`把 ${tree.branch} 合并到主工作区当前分支`}
                          disabled={mergingPath === tree.path}
                          onClick={() => void handleMergeIntoMain(tree)}
                          className="rounded px-1.5 py-0.5 text-[11px] font-medium text-emerald-600 hover:bg-emerald-500/10 hover:text-emerald-500 disabled:opacity-50 dark:text-emerald-400"
                        >
                          {mergingPath === tree.path ? '合并中…' : '合到主工作区'}
                        </button>
                      )}
                      {!tree.isMain && (
                        <button
                          type="button"
                          title={tree.occupiedByTeam ? '团队占用中，删除前请先在团队看板收尾' : '删除这个 worktree'}
                          onClick={() => setConfirmRemovePath(confirming ? null : tree.path)}
                          className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        >
                          删除
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 元信息行：目录名、脏文件、ahead/behind、匹配的 PR 徽章 */}
                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 pl-4 text-[11px] text-muted-foreground">
                    <span className="truncate font-mono opacity-80" title={tree.path}>
                      <FolderGit2 className="mr-1 inline h-3 w-3 align-[-2px] opacity-60" />
                      {folderName}
                    </span>
                    {tree.dirtyCount > 0 && (
                      <span className="text-amber-600 dark:text-amber-400">
                        {tree.dirtyCount} 个未提交
                      </span>
                    )}
                    {(tree.ahead > 0 || tree.behind > 0) && (
                      <span className="font-mono">
                        {tree.ahead > 0 ? `↑${tree.ahead}` : ''}
                        {tree.ahead > 0 && tree.behind > 0 ? ' ' : ''}
                        {tree.behind > 0 ? `↓${tree.behind}` : ''}
                      </span>
                    )}
                    {matchedPr && (
                      <button
                        type="button"
                        onClick={() => openGitHubPr(matchedPr.number)}
                        title={`PR #${matchedPr.number}: ${matchedPr.title}`}
                        className="inline-flex items-center gap-1 rounded px-1 py-0.2 font-mono text-[10.5px] text-foreground-secondary transition-colors hover:bg-[var(--bg-hover)] hover:text-foreground"
                      >
                        <GitFork
                          className={cn(
                            'h-3 w-3',
                            matchedPr.state === 'merged'
                              ? 'text-violet-500'
                              : 'text-emerald-600 dark:text-emerald-400',
                          )}
                        />
                        <span>#{matchedPr.number}</span>
                        {matchedPr.checksState === 'failing' ? (
                          <XCircle className="h-3 w-3 text-destructive" />
                        ) : matchedPr.checksState === 'passing' ? (
                          <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                        ) : matchedPr.checksState === 'pending' ? (
                          <Clock className="h-3 w-3 text-sky-500" />
                        ) : null}
                      </button>
                    )}
                  </div>

                  {/* 运行中会话直达跳转 */}
                  {runningSessions.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1 pl-4">
                      {runningSessions.map((rs, idx) => (
                        <button
                          key={rs.sessionFile || idx}
                          type="button"
                          onClick={() =>
                            void activateWorkspace(tree.path, {
                              sessionId: rs.sessionId || undefined,
                              sessionFile: rs.sessionFile,
                            })
                          }
                          className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-[var(--brand)]/[0.08] px-2 py-0.5 text-[11px] text-foreground transition-colors hover:bg-[var(--brand)]/15"
                        >
                          <SessionRunningPixelGrid className="scale-75" />
                          <span className="truncate">运行中会话 {idx + 1}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {confirming && (
                    <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/[0.04] px-2.5 py-1.5 text-[11.5px]">
                      <span className="text-foreground-secondary">
                        {tree.occupiedByTeam
                          ? '该 worktree 被团队任务占用，确认强删？'
                          : `确认删除这个 worktree？${tree.dirtyCount > 0 ? `将丢弃 ${tree.dirtyCount} 个未提交改动。` : ''}${tree.runningCount > 0 ? `将先停止 ${tree.runningCount} 个运行中会话并关闭它的终端。` : ''}`}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={removingPath === tree.path}
                          onClick={() => setConfirmRemovePath(null)}
                          className="rounded px-2 py-0.5 text-muted-foreground hover:bg-[var(--bg-hover)]"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={removingPath === tree.path}
                          onClick={() => void handleRemove(tree)}
                          className="rounded bg-destructive/90 px-2 py-0.5 font-medium text-white hover:bg-destructive disabled:opacity-50"
                        >
                          {removingPath === tree.path ? '删除中…' : '删除'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
