import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useUIStore } from '@renderer/stores/ui-store'
import { ChevronRight, EyeOff, FolderOpen, Plus, Search, X } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { rememberTitleFollowsLatest } from '@renderer/lib/session-title-follow'
import { activateWorkspace } from '@renderer/lib/activate-workspace'
import { closeWorkspaceTerminals } from '@renderer/features/terminal/close-workspace-terminals'
import { SidebarAnimatedCollapse } from '@renderer/components/ui/sidebar-animated-collapse'
import { SandboxContextMenuPortal } from './sandbox-context-menu'
import { useSandboxContextMenu } from './use-sandbox-context-menu'
import { SessionContextMenuPortal } from './session-context-menu'
import { useSessionContextMenu } from './use-session-context-menu'
import { ProjectContextMenuPortal } from './project-context-menu'
import { SessionArchiveDialog } from './session-archive-dialog'
import { SessionTrashDialog } from './session-trash-dialog'
import { useProjectContextMenu } from './use-project-context-menu'
import { enterBlankSession } from '@renderer/lib/blank-session-transition'
import { refreshWorkspaceSessionLists } from '@renderer/lib/refresh-workspace-session-lists'
import { SIDEBAR_RELOAD_EVENT } from '@renderer/lib/reload-current-session-data'
import { sessionFilesEqual } from '@renderer/lib/session-file-key'
import {
  diskProjectName,
  isSandboxPath,
  type SandboxEntry,
  type SessionItem,
} from './project-sidebar-types'
import { matchesSessionQuery } from './project-session-tree'
import { projectFolderOrder } from './project-folder-order'
import { ProjectDiskRow, ProjectSessionTree, SandboxDialogRow } from './project-sidebar-rows'
import { groupSidebarProjects } from './project-worktree-groups'
import { useProjectWorktrees } from './use-project-worktrees'
import { resolveProjectDisplayName, uniqueWorkspacePaths, workspacePathKey, workspacePathsEqual } from '@shared/workspace-path'
import { capRecentProjects } from '@shared/recent-projects'
import type { GitWorktree } from '@shared/git-worktree'
import { toast } from 'sonner'
import { cn } from '@renderer/lib/utils'
import { countAttention, selectSessionAttention } from '@renderer/lib/session-attention'
import { SessionAttentionDot } from './session-attention-dot'
import { aggregateSessionsAttention, matchesAttentionFilter, type SidebarSessionFilter } from './pinned-sessions'

import { HiddenProjectsDialog } from './hidden-projects-dialog'
import { moveSidebarItem, useSidebarReorder } from './sidebar-reorder'
import './project-sidebar.css'

const TEMP_CHATS_OPEN_KEY = 'pi-desktop:sidebar-temp-chats-open'
/** 旧版把隐藏项目存在 localStorage，现已迁到主进程 hiddenWorktrees；此键只用于一次性迁移。 */
const LEGACY_HIDDEN_PROJECTS_KEY = 'pi-desktop:hidden-projects'
const MANUAL_PROJECT_ORDER_KEY = 'pi-desktop:project-manual-order'
/** 展开的项目（记住用户手动的展开/折叠，重启后还原，应用自己不会折叠） */
const EXPANDED_PROJECTS_KEY = 'pi-desktop:expanded-projects'

type SessionsByWorkspace = Record<string, SessionItem[]>
/**
 * 按项目缓存的会话列表必须跨侧栏卸载存活：进入设置页会卸载整棵侧栏，返回后若从空表重建，
 * 已展开的项目（展开状态存在 localStorage）会一直渲染成“无会话”，直到再点一次该项目。
 */
const sessionsByWorkspaceCache: SessionsByWorkspace = {}

function readPathList(key: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  } catch { return [] }
}

function savePathList(key: string, paths: string[]) {
  try { localStorage.setItem(key, JSON.stringify(paths)) } catch { /* storage unavailable */ }
}

function readSectionOpen(): boolean {
  try {
    return localStorage.getItem(TEMP_CHATS_OPEN_KEY) === '1'
  } catch {
    return false
  }
}

function writeSectionOpen(open: boolean): void {
  try {
    localStorage.setItem(TEMP_CHATS_OPEN_KEY, open ? '1' : '0')
  } catch {
    /* storage unavailable: session-only state */
  }
}

export function ProjectSidebar({
  onOpenProject,
  openProjectLabel,
}: {
  onOpenProject: () => void
  openProjectLabel: string
}) {
  const { t } = useTranslation()
  const collapsed = useUIStore((s) => s.sidebarCollapsed)
  const currentWorkspace = useUIStore((s) => s.currentWorkspace)
  const ephemeralSandboxDraft = useUIStore((s) => s.ephemeralSandboxDraft)
  const recentProjects = useUIStore((s) => s.recentProjects)
  const projectDisplayNames = useUIStore((s) => s.projectDisplayNames)
  const sessions = useUIStore((s) => s.sessions)
  const sessionsWorkspace = useUIStore((s) => s.sessionsWorkspace)
  const currentKey = workspacePathKey(currentWorkspace)
  const currentSessionId = useUIStore((s) => s.currentSessionId)
  const [sessionsByWorkspace, setSessionsByWorkspaceState] = useState<SessionsByWorkspace>(() => ({ ...sessionsByWorkspaceCache }))
  const setSessionsByWorkspace = useCallback(
    (updater: (previous: SessionsByWorkspace) => SessionsByWorkspace) => {
      setSessionsByWorkspaceState((previous) => {
        const next = updater(previous)
        if (next === previous) return previous
        for (const key of Object.keys(sessionsByWorkspaceCache)) delete sessionsByWorkspaceCache[key]
        Object.assign(sessionsByWorkspaceCache, next)
        return next
      })
    },
    [],
  )
  /** 本次挂载里已请求过（含失败）的项目，避免补拉失败时反复重试。 */
  const prefetchedProjectSessions = useRef<Set<string>>(new Set())
  const [loadingSessionPaths, setLoadingSessionPaths] = useState<Set<string>>(() => new Set())
  const [sessionErrors, setSessionErrors] = useState<Record<string, string>>({})
  const [repositoryOpen, setRepositoryOpen] = useState<Record<string, boolean>>({})
  const [sandboxes, setSandboxes] = useState<SandboxEntry[]>([])
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() => new Set(readPathList(EXPANDED_PROJECTS_KEY)))
  const [recentProjectsFixedOrder, setRecentProjectsFixedOrder] = useState(false)
  /** 隐藏项目：主进程 hiddenWorktrees 是唯一事实源，这里存一份组件可见的副本。 */
  const hiddenProjects = useUIStore((s) => s.hiddenProjects)
  const setHiddenProjects = useUIStore((s) => s.setHiddenProjects)
  const [manualOrder, setManualOrder] = useState(() => readPathList(MANUAL_PROJECT_ORDER_KEY))
  const [hiddenOpen, setHiddenOpen] = useState(false)
  /** 回收站全屏列表（所有项目）。 */
  const [trashOpen, setTrashOpen] = useState(false)
  /** 归档全屏列表：null 关着，'' 表示全部项目，其它值是只看这个项目。 */
  const [archiveScope, setArchiveScope] = useState<{ path?: string } | null>(null)
  /** 用户当场隐藏了「正在打开的那个项目」：只有这种情况才允许当前项目从侧栏消失。 */
  const [explicitlyHiddenWhileActive, setExplicitlyHiddenWhileActive] = useState<Set<string>>(() => new Set())
  const fixedOrderRef = useRef(false)
  // Temporary chats start collapsed (remembered); they open by themselves when the active
  // conversation lives there (new temp chat / opened sandbox) so it is never hidden.
  const [sectionOpen, setSectionOpenState] = useState(() => readSectionOpen())
  // 项目展开状态持久化：只有用户点折叠才折叠，重启/刷新同样保留
  useEffect(() => {
    savePathList(EXPANDED_PROJECTS_KEY, [...expandedPaths])
  }, [expandedPaths])
  const autoOpenedRef = useRef(false)
  const setSectionOpen = useCallback((next: boolean) => {
    autoOpenedRef.current = false
    setSectionOpenState(next)
    writeSectionOpen(next)
  }, [])
  const [sessionQuery, setSessionQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [sessionScope, setSessionScope] = useState<'project' | 'all'>('project')
  const [statusFilter, setStatusFilter] = useState<SidebarSessionFilter>('all')
  const sessionAttention = useUIStore((s) => s.sessionAttention) ?? {}
  const { working: runningCount, needsYou, done } = useMemo(
    () => countAttention(sessionAttention),
    [sessionAttention],
  )
  const attentionCount = needsYou + done
  const scopeLabel = t(sessionScope === 'project' ? 'common:sidebar.thisProject' : 'common:sidebar.allProjects')
  const searchActive = sessionQuery.trim().length > 0
  const filterActive = searchActive || statusFilter !== 'all'
  /** 当前工作区默认不被隐藏/读不到过滤掉，除非用户刚刚亲手隐藏了它。 */
  const keepVisibleWhileActive = useCallback(
    (path: string) =>
      !!currentWorkspace
      && workspacePathsEqual(path, currentWorkspace)
      && !explicitlyHiddenWhileActive.has(workspacePathKey(currentWorkspace)),
    [currentWorkspace, explicitlyHiddenWhileActive],
  )
  const projectPaths = useMemo(() => {
    const order = projectFolderOrder(
      recentProjects.filter((path) => !isSandboxPath(path)),
      currentWorkspace && !isSandboxPath(currentWorkspace) ? currentWorkspace : null,
      recentProjectsFixedOrder,
    )
    const sorted = recentProjectsFixedOrder
      ? [...order].sort((a, b) => {
        const ai = manualOrder.findIndex((p) => workspacePathsEqual(p, a))
        const bi = manualOrder.findIndex((p) => workspacePathsEqual(p, b))
        return (ai < 0 ? Number.MAX_SAFE_INTEGER : ai) - (bi < 0 ? Number.MAX_SAFE_INTEGER : bi)
      })
      : order
    // 当前工作区不被「还没同步过来的旧隐藏列表」吞掉（隐藏列表与 workspace.open 是两条 IPC，
    // 读到旧列表会让正在干活的项目彻底消失）；但用户当场点了隐藏就要真的收起。
    return sorted.filter((path) =>
      keepVisibleWhileActive(path) || !hiddenProjects.some((hidden) => workspacePathsEqual(hidden, path)),
    )
  }, [recentProjects, currentWorkspace, recentProjectsFixedOrder, manualOrder, hiddenProjects, explicitlyHiddenWhileActive])

  const setOrderMode = (fixed: boolean) => {
    fixedOrderRef.current = fixed
    setRecentProjectsFixedOrder(fixed)
    void ipcClient.invoke('settings.set', { key: 'recentProjectsFixedOrder', value: fixed }).catch(() => {
      fixedOrderRef.current = !fixed
      setRecentProjectsFixedOrder(!fixed)
      toast.error('保存排序设置失败，请重试')
    })
  }
  // 进入某个项目就撤掉「当场隐藏」的记录：之后它若还残留在旧隐藏列表里，
  // 也要靠 keepVisibleWhileActive 兜住，而不是被同一次点击永久豁免。
  useEffect(() => {
    if (!currentKey) return
    setExplicitlyHiddenWhileActive((previous) => {
      if (!previous.has(currentKey)) return previous
      const next = new Set(previous)
      next.delete(currentKey)
      return next
    })
  }, [currentKey])
  const hideProjects = (paths: string[]) => {
    const targets = uniqueWorkspacePaths(paths.filter(Boolean))
    if (!targets.length) return
    if (currentWorkspace && targets.some((target) => workspacePathsEqual(target, currentWorkspace))) {
      setExplicitlyHiddenWhileActive((previous) => new Set(previous).add(workspacePathKey(currentWorkspace)))
    }
    // 立即隐藏（乐观更新），再以主进程返回的列表校准
    setHiddenProjects([...hiddenProjects, ...targets])
    // 隐藏 = 不再跑这个项目：关掉归属它的终端（含跑 git 命令的窗口），进程不留在后台。
    void closeWorkspaceTerminals(targets).catch(() => {})
    void ipcClient
      .invoke('project.hide', { paths: targets })
      .then((res) => {
        if (Array.isArray(res?.hiddenProjects)) setHiddenProjects(res.hiddenProjects)
        window.dispatchEvent(new CustomEvent('pi-desktop:settings-changed', { detail: { key: 'hiddenWorktrees' } }))
      })
      .catch(() => toast.error('隐藏项目失败，请重试'))
  }
  const restoreProject = async (path: string) => {
    try {
      // 恢复交给主进程：放回 MRU 并解除隐藏，避免渲染进程拿旧列表整表覆盖冲掉刚加的项目。
      const res = await ipcClient.invoke('project.restoreRecent', { path })
      if (res?.ok === false) throw new Error(res?.error || 'restore failed')
      if (Array.isArray(res?.recentProjects)) useUIStore.setState({ recentProjects: res.recentProjects })
      if (Array.isArray(res?.hiddenProjects)) setHiddenProjects(res.hiddenProjects)
      else setHiddenProjects(hiddenProjects.filter((item) => !workspacePathsEqual(item, path)))
      window.dispatchEvent(new CustomEvent('pi-desktop:settings-changed', { detail: { key: 'hiddenWorktrees' } }))
    } catch {
      toast.error('恢复项目失败，请重试')
    }
  }
  const worktrees = useProjectWorktrees(projectPaths)
  const projectGroups = useMemo(() => groupSidebarProjects(
    // 当前工作区不进 missingPaths 的过滤：盘还没就绪时也不能把正在干活的项目从侧栏摘掉
    projectPaths.filter((path) => keepVisibleWhileActive(path) || !worktrees.missingPaths.has(workspacePathKey(path))),
    worktrees.listings,
  ).map((group) => ({
    ...group,
    projects: group.projects.filter((project) =>
      keepVisibleWhileActive(project.path)
      || !hiddenProjects.some((hidden) => workspacePathsEqual(hidden, project.path)),
    ),
  })).filter((group) => group.projects.length > 0), [projectPaths, worktrees.listings, worktrees.missingPaths, hiddenProjects, keepVisibleWhileActive])
  const projectKey = (group: (typeof projectGroups)[number]) =>
    projectPaths.find((path) => group.projects.some((project) => workspacePathsEqual(path, project.path))) || group.projects[0].path
  const projectDrag = useSidebarReorder((source, target, after) => {
    const order = projectGroups.map(projectKey)
    const moved = moveSidebarItem(order, source, target, after)
    if (moved === order) return
    const next = uniqueWorkspacePaths([...moved, ...projectPaths, ...manualOrder])
    setManualOrder(next)
    savePathList(MANUAL_PROJECT_ORDER_KEY, next)
    if (!recentProjectsFixedOrder) setOrderMode(true)
  })
  const diskPaths = useMemo(() => projectGroups.flatMap((group) => group.projects.map((project) => project.path)), [projectGroups])
  const activeRepository = projectGroups.find((group) => group.repositoryPath && group.projects.some((project) => workspacePathsEqual(project.path, currentWorkspace)))?.key

  useEffect(() => {
    if (activeRepository) setRepositoryOpen((previous) => ({ ...previous, [activeRepository]: true }))
  }, [activeRepository, currentKey])

  const refreshSandboxes = useCallback(() => {
    ipcClient
      .invoke('workspace.sandbox.list')
      .then((r) => setSandboxes(r?.sandboxes || []))
      .catch(() => setSandboxes([]))
  }, [])

  const sandboxMenu = useSandboxContextMenu(refreshSandboxes)

  const loadWorkspaceSessions = useCallback(async (workspaceId: string) => {
    if (!workspaceId || isSandboxPath(workspaceId)) return
    const key = workspacePathKey(workspaceId)
    setLoadingSessionPaths((previous) => new Set(previous).add(key))
    try {
      await refreshWorkspaceSessionLists({ workspaceIds: [workspaceId] })
    } finally {
      setLoadingSessionPaths((previous) => {
        const next = new Set(previous)
        next.delete(key)
        return next
      })
    }
  }, [])

  const refreshSessionsAfterMutation = useCallback(
    (workspacePath?: string) => {
      const targetPath = workspacePath || currentWorkspace
      if (targetPath && !isSandboxPath(targetPath)) {
        void loadWorkspaceSessions(targetPath)
        return
      }
      void refreshWorkspaceSessionLists()
    },
    [currentWorkspace, loadWorkspaceSessions],
  )

  /**
   * 重命名只改标题，列表顺序不变：本地原地更新，避免整列表重拉引起的重渲染闪烁。
   * 主进程已把新标题写入 JSONL，后续任意一次刷新都会读到一致的值。
   */
  const applySessionRenamed = useCallback(
    (payload: { sessionFile: string; title: string; workspacePath: string }) => {
      const { sessionFile, title, workspacePath } = payload
      const applyTitle = (items: SessionItem[]) => {
        let changed = false
        const next = items.map((s) => {
          if (s.sessionFile && sessionFilesEqual(s.sessionFile, sessionFile)) {
            changed = true
            return { ...s, title }
          }
          return s
        })
        return changed ? next : items
      }
      setSessionsByWorkspace((previous) => {
        const key = workspacePathKey(workspacePath)
        const current = previous[key]
        if (!current) return previous
        const next = applyTitle(current)
        return next === current ? previous : { ...previous, [key]: next }
      })
      if (workspacePathsEqual(workspacePath, useUIStore.getState().currentWorkspace)) {
        useUIStore.setState((state) => {
          const next = applyTitle(state.sessions)
          return next === state.sessions ? {} : { sessions: next }
        })
      }
    },
    [],
  )

  /**
   * 删除确认后立即从侧栏移除条目：删除 IPC 要等 worker 重建 runtime，先给用户即时反馈，
   * 删除完成或失败后再以整列表刷新校准。
   */
  const applySessionRemoved = useCallback(
    (payload: { sessionFile: string; workspacePath: string }) => {
      const { sessionFile, workspacePath } = payload
      const removeByFile = (items: SessionItem[]) =>
        items.filter((s) => !(s.sessionFile && sessionFilesEqual(s.sessionFile, sessionFile)))
      setSessionsByWorkspace((previous) => {
        const key = workspacePathKey(workspacePath)
        const current = previous[key]
        if (!current) return previous
        const next = removeByFile(current)
        return next.length === current.length ? previous : { ...previous, [key]: next }
      })
      if (workspacePathsEqual(workspacePath, useUIStore.getState().currentWorkspace)) {
        useUIStore.setState((state) => {
          const next = removeByFile(state.sessions)
          return next.length === state.sessions.length ? {} : { sessions: next }
        })
      }
    },
    [],
  )

  // Judge by the path, not by the loaded list: a temp chat's first message moves the view into a
  // sandbox that is listed only once its session is bound, and in that gap the section folded away.
  const activeInTempChats = !!ephemeralSandboxDraft || (!!currentWorkspace && isSandboxPath(currentWorkspace))
  // Auto-open is not remembered — only the user's own toggles are — and it folds back once the
  // active conversation leaves temp chats (the app starts in a temp-chat draft).
  const sectionOpenRef = useRef(sectionOpen)
  sectionOpenRef.current = sectionOpen
  useEffect(() => {
    if (activeInTempChats) {
      if (sectionOpenRef.current) return
      autoOpenedRef.current = true
      setSectionOpenState(true)
    } else if (autoOpenedRef.current) {
      autoOpenedRef.current = false
      setSectionOpenState(false)
    }
  }, [activeInTempChats])

  const sessionMenu = useSessionContextMenu(refreshSessionsAfterMutation)

  useEffect(() => {
    const onChanged = () => refreshSandboxes()
    window.addEventListener('pi-desktop:sandboxes-changed', onChanged)
    return () => window.removeEventListener('pi-desktop:sandboxes-changed', onChanged)
  }, [refreshSandboxes])

  /** 仅采纳最新一次重读的结果：迟到的旧响应不能把刚添加/刚恢复的项目冲掉。 */
  const reloadSeqRef = useRef(0)
  const hiddenMigrationRef = useRef(false)

  /** 旧版 localStorage 隐藏列表 → 主进程 hiddenWorktrees 的一次性迁移。 */
  const migrateLegacyHiddenProjects = useCallback(() => {
    if (hiddenMigrationRef.current) return
    hiddenMigrationRef.current = true
    let legacy: string[] = []
    try {
      const raw = localStorage.getItem(LEGACY_HIDDEN_PROJECTS_KEY)
      legacy = raw ? readPathList(LEGACY_HIDDEN_PROJECTS_KEY) : []
      if (raw) localStorage.removeItem(LEGACY_HIDDEN_PROJECTS_KEY)
    } catch { return }
    if (!legacy.length) return
    void ipcClient
      .invoke('project.hide', { paths: legacy })
      .then((res) => {
        if (Array.isArray(res?.hiddenProjects)) setHiddenProjects(res.hiddenProjects)
      })
      .catch(() => {})
  }, [setHiddenProjects])

  const reloadSidebarSettings = useCallback(() => {
    const seq = ++reloadSeqRef.current
    ipcClient
      .invoke('settings.get', { key: 'recentProjects' })
      .then((res) => {
        if (seq !== reloadSeqRef.current) return
        if (workspacePathKey(useUIStore.getState().currentWorkspace) !== workspacePathKey(currentWorkspace)) return
        const list = res?.settings?.recentProjects as string[] | undefined
        if (list) {
          const diskOnly = list.filter((p) => !isSandboxPath(p))
          const merged = [...diskOnly]
          if (currentWorkspace && !isSandboxPath(currentWorkspace) && !merged.some((p) => workspacePathsEqual(p, currentWorkspace))) {
            if (fixedOrderRef.current) merged.push(currentWorkspace)
            else merged.unshift(currentWorkspace)
          }
          const next = capRecentProjects(uniqueWorkspacePaths(merged))
          useUIStore.setState((state) => {
            // 顺序/内容无变化时保持引用稳定，避免固定顺序下每次切换工作区都触发整个侧栏重渲染
            const prev = state.recentProjects
            if (prev.length === next.length && prev.every((p, i) => p === next[i])) return {}
            return { recentProjects: next }
          })
        }
      })
      .catch(() => {})
    ipcClient
      .invoke('settings.get', { key: 'hiddenWorktrees' })
      .then((res) => {
        if (seq !== reloadSeqRef.current) return
        const hidden = res?.settings?.hiddenWorktrees
        if (Array.isArray(hidden)) {
          setHiddenProjects(hidden.filter((p): p is string => typeof p === 'string' && !!p))
        }
        migrateLegacyHiddenProjects()
      })
      .catch(() => {})
    ipcClient
      .invoke('settings.get', { key: 'recentProjectsFixedOrder' })
      .then((res) => {
        const v = res?.settings?.recentProjectsFixedOrder === true
        fixedOrderRef.current = v
        setRecentProjectsFixedOrder(v)
      })
      .catch(() => {})
    ipcClient
      .invoke('settings.get', { key: 'sessionTitleFollowsLatest' })
      .then((res) => {
        const v = res?.settings?.sessionTitleFollowsLatest === true
        // 开关本身在 设置 → 侧栏，这里只维护发送时要读的模块缓存。
        rememberTitleFollowsLatest(v)
      })
      .catch(() => {})
    ipcClient
      .invoke('settings.get', { key: 'projectDisplayNames' })
      .then((res) => {
        const names = res?.settings?.projectDisplayNames as Record<string, string> | undefined
        if (names && typeof names === 'object') {
          useUIStore.setState({ projectDisplayNames: names })
        }
      })
      .catch(() => {})
  }, [currentWorkspace, setHiddenProjects, migrateLegacyHiddenProjects])

  const handleProjectListChange = useCallback(() => {
    worktrees.refresh()
    reloadSidebarSettings()
    refreshSessionsAfterMutation()
  }, [worktrees, reloadSidebarSettings, refreshSessionsAfterMutation])
  const projectMenu = useProjectContextMenu(handleProjectListChange)

  useEffect(() => {
    refreshSandboxes()
    reloadSidebarSettings()
  }, [refreshSandboxes, reloadSidebarSettings])

  useEffect(() => {
    const onSettingsChanged = (event: Event) => {
      const detail = (event as CustomEvent).detail as { key?: string } | undefined
      if (
        !detail?.key ||
        detail.key === 'recentProjects' ||
        detail.key === 'recentProjectsFixedOrder' ||
        detail.key === 'sessionTitleFollowsLatest' ||
        detail.key === 'projectDisplayNames' ||
        detail.key === 'hiddenWorktrees'
      ) {
        reloadSidebarSettings()
      }
    }
    window.addEventListener('pi-desktop:settings-changed', onSettingsChanged)
    return () => window.removeEventListener('pi-desktop:settings-changed', onSettingsChanged)
  }, [reloadSidebarSettings])

  // The top-right reload button also refreshes projects, worktrees and open session lists.
  const refreshProjects = useRef<() => void>(() => {})
  refreshProjects.current = () => {
    worktrees.refresh()
    reloadSidebarSettings()
    refreshSandboxes()
    const visible = diskPaths.filter((path) => expandedPaths.has(workspacePathKey(path)))
    void refreshWorkspaceSessionLists({ workspaceIds: visible })
  }
  useEffect(() => {
    const onReload = () => refreshProjects.current()
    window.addEventListener(SIDEBAR_RELOAD_EVENT, onReload)
    return () => window.removeEventListener(SIDEBAR_RELOAD_EVENT, onReload)
  }, [])

  // Current project only on startup / workspace switch — never every recent project.
  useEffect(() => {
    if (!currentWorkspace || isSandboxPath(currentWorkspace)) return
    const frame = requestAnimationFrame(() => {
      setExpandedPaths((previous) => {
        if (previous.has(currentKey)) return previous
        return new Set(previous).add(currentKey)
      })
      void loadWorkspaceSessions(currentWorkspace)
    })
    return () => cancelAnimationFrame(frame)
  }, [currentWorkspace, currentKey, loadWorkspaceSessions])

  useEffect(() => {
    const onWorkspaceSessions = (event: Event) => {
      const { workspaceId, sessions: list, error } = (event as CustomEvent).detail as {
        workspaceId: string
        sessions?: SessionItem[]
        error?: string
      }
      const key = workspacePathKey(workspaceId)
      setSessionErrors((previous) => ({ ...previous, [key]: error || '' }))
      if (list) setSessionsByWorkspace((previous) => ({ ...previous, [key]: list }))
    }
    window.addEventListener('pi-desktop:workspace-sessions', onWorkspaceSessions)
    return () => window.removeEventListener('pi-desktop:workspace-sessions', onWorkspaceSessions)
  }, [])

  useEffect(() => {
    if (sessionScope !== 'all' || !searchActive) return
    let cancelled = false
    void (async () => {
      for (const path of diskPaths) {
        if (cancelled) return
        if (!workspacePathsEqual(path, currentWorkspace)) await loadWorkspaceSessions(path)
      }
    })()
    return () => { cancelled = true }
  }, [sessionScope, searchActive, diskPaths, currentWorkspace, loadWorkspaceSessions])

  const switchDiskProject = async (path: string) => {
    if (workspacePathsEqual(path, currentWorkspace) && !ephemeralSandboxDraft) return
    try {
      await activateWorkspace(path)
    } catch (e) {
      console.error('[ProjectSidebar] switch failed:', e)
    }
  }

  const handleNewSandboxDialog = () => {
    enterBlankSession('ephemeral-sandbox')
    void import('@renderer/lib/composer-run-display').then((m) => m.refreshComposerRunDisplay())
  }

  const openSandboxDialog = async (box: SandboxEntry) => {
    try {
      let sessionId = box.sessionId
      let sessionFile = box.sessionFile
      if (!sessionId || !sessionFile) {
        const listRes = await ipcClient.invoke('session.list', { workspaceId: box.path })
        const latest = ((listRes?.sessions || []) as SessionItem[]).find((s) => s.sessionId && s.sessionFile)
        if (!latest?.sessionFile) {
          refreshSandboxes()
          return
        }
        sessionId = latest.sessionId
        sessionFile = latest.sessionFile
      }
      if (box.path === currentWorkspace && currentSessionId === sessionId && !ephemeralSandboxDraft) return
      await activateWorkspace(box.path, { sessionId, sessionFile })
    } catch (e) {
      console.error('[ProjectSidebar] open sandbox failed:', e)
    }
  }

  const handleNewSessionInProject = async (workspacePath: string) => {
    if (!workspacePath || isSandboxPath(workspacePath)) return
    try {
      if (!workspacePathsEqual(workspacePath, currentWorkspace)) {
        await activateWorkspace(workspacePath, { preferHome: true })
      } else {
        enterBlankSession('pending-project')
        void import('@renderer/lib/composer-run-display').then((m) => m.refreshComposerRunDisplay())
      }
      setExpandedPaths((prev) => new Set(prev).add(workspacePathKey(workspacePath)))
    } catch (e) {
      console.error('New session (home) failed:', e)
    }
  }

  useEffect(() => {
    if (!currentWorkspace || isSandboxPath(currentWorkspace)) return
    if (sessions.length === 0 && !workspacePathsEqual(sessionsWorkspace, currentWorkspace)) return
    setSessionsByWorkspace((previous) => previous[currentKey] === sessions ? previous : { ...previous, [currentKey]: sessions })
  }, [currentWorkspace, currentKey, sessionsWorkspace, sessions])

  const mergedSessionsByWorkspace = useMemo(() => {
    const next = { ...sessionsByWorkspace }
    if (currentWorkspace && !isSandboxPath(currentWorkspace)) {
      // 空列表不覆盖已有缓存：setSessions([]) 只说明“当前没有已加载的列表”
      // （例如 SDK 运行时变更后先清空再重拉），不代表项目真的没有会话。
      if (sessions.length > 0) {
        next[currentKey] = sessions
      }
    }
    return next
  }, [sessionsByWorkspace, currentWorkspace, currentKey, sessions])

  // 侧栏整体重建后（进入设置页返回、界面刷新等）只补当前项目是不够的：
  // 已展开但没有缓存的项目必须补拉一次，否则会显示“无会话”。
  useEffect(() => {
    if (searchActive) return
    for (const path of diskPaths) {
      const key = workspacePathKey(path)
      if (!expandedPaths.has(key)) continue
      if (key in sessionsByWorkspace || loadingSessionPaths.has(key)) continue
      if (prefetchedProjectSessions.current.has(key)) continue
      prefetchedProjectSessions.current.add(key)
      void loadWorkspaceSessions(path)
    }
  }, [diskPaths, expandedPaths, sessionsByWorkspace, loadingSessionPaths, loadWorkspaceSessions, searchActive])

  const visiblePaths = filterActive
    ? diskPaths.filter((path) => {
      if (sessionScope !== 'all' && searchActive && !workspacePathsEqual(path, currentWorkspace)) return false
      const key = workspacePathKey(path)
      const list = mergedSessionsByWorkspace[key]
      if (!list) {
        return !searchActive || loadingSessionPaths.has(key) || !!sessionErrors[key]
          ? (statusFilter === 'all' && (loadingSessionPaths.has(key) || !!sessionErrors[key]))
          : false
      }
      return list.some((session) => {
        if (searchActive && !matchesSessionQuery(session, sessionQuery)) return false
        if (statusFilter !== 'all' && !matchesAttentionFilter(selectSessionAttention(session.sessionFile, sessionAttention), statusFilter)) {
          return false
        }
        return true
      })
    })
    : diskPaths
  const visibleSandboxes = searchActive
    ? (statusFilter === 'all'
      ? sandboxes.filter((box) => (sessionScope === 'all' || box.path === currentWorkspace)
        && box.label.toLowerCase().includes(sessionQuery.trim().toLowerCase()))
      : [])
    : (statusFilter === 'all' ? sandboxes : [])

  const renderProject = (project: GitWorktree, grouped: boolean, repositoryPath?: string | null, siblingPaths?: string[], sortKey?: string) => {
    const { path } = project
    const key = workspacePathKey(path)
    const open = filterActive || expandedPaths.has(key)
    const rows = mergedSessionsByWorkspace[key] || []
    const fallbackName = grouped && project.isMain ? t('common:sidebar.mainWorktree') : diskProjectName(path)
    const displayName = resolveProjectDisplayName(projectDisplayNames, path, fallbackName, { grouped })
    return <ProjectDiskRow
      key={key}
      path={path}
      name={displayName}
      branch={project.detached ? t('common:sidebar.detachedWorktree') : project.branch}
      worktree={grouped}
      active={workspacePathsEqual(path, currentWorkspace)}
      open={open}
      attention={aggregateSessionsAttention(rows, sessionAttention)}
      onOpenProject={() => {
        setExpandedPaths((previous) => new Set(previous).add(key))
        void switchDiskProject(path)
      }}
      onToggleOpen={() => {
        const willExpand = !expandedPaths.has(key)
        setExpandedPaths((previous) => {
          const next = new Set(previous)
          if (next.has(key)) next.delete(key)
          else next.add(key)
          return next
        })
        // 缓存为空同样要重拉：空白名单可能来自一次失败的列表请求，不能就此定格成“无会话”。
        if (willExpand && !mergedSessionsByWorkspace[key]?.length) void loadWorkspaceSessions(path)
      }}
      onNewSession={() => void handleNewSessionInProject(path)}
      onOpenTrash={() => setTrashOpen(true)}
      dragSource={!filterActive && sortKey ? { draggable: true, onDragStart: (event) => projectDrag.start(event, sortKey, 'projects'), onDragEnd: projectDrag.end } : undefined}
      dropTarget={!filterActive && sortKey ? projectDrag.target(sortKey, 'projects') : undefined}
      onProjectContextMenu={(event) =>
        projectMenu.open(event, path, displayName, {
          repositoryPath: repositoryPath || path,
          isSecondaryWorktree: grouped && !project.isMain,
          siblingPaths,
        })
      }
      sessionTree={<ProjectSessionTree
        workspacePath={path}
        projectSessions={rows}
        searchQuery={sessionQuery}
        statusFilter={statusFilter}
        loading={loadingSessionPaths.has(key) && rows.length === 0}
        error={sessionErrors[key]}
        onRetry={() => void loadWorkspaceSessions(path)}
        currentWorkspace={currentWorkspace}
        currentSessionId={currentSessionId}
        onSessionContextMenu={(event, payload) => sessionMenu.open(event, payload)}
      />}
    />
  }

  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-1 py-1">
        <button
          type="button"
          onClick={() => void handleNewSandboxDialog()}
          title={t('sidebar.tempChat')}
          className="chrome-icon-btn flex h-8 w-8 items-center justify-center rounded-lg"
        >
          <Plus className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onOpenProject}
          title={openProjectLabel}
          className="chrome-icon-btn flex h-8 w-8 items-center justify-center rounded-lg"
        >
          <FolderOpen className="h-4 w-4" />
        </button>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col pb-1">
      <div className="sidebar-search-block sticky top-[-4px] z-20 border-b border-border/40 bg-[var(--surface-sidebar)] px-3 py-3">
        <div className="workbench-search sidebar-search">
          <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <input
            ref={searchInputRef}
            type="search"
            value={sessionQuery}
            onChange={(e) => setSessionQuery(e.target.value)}
            aria-label={t('common:sidebar.searchSessions')}
            aria-description={`${t('common:sidebar.searchScope')}: ${scopeLabel}`}
            placeholder={t('common:sidebar.searchSessions')}
          />
          {searchActive && <button type="button" className="workbench-icon" aria-label={t('common:sidebar.clearSearch')} onClick={() => {
            setSessionQuery('')
            searchInputRef.current?.focus()
          }}><X className="h-3.5 w-3.5" /></button>}
          <button
            type="button"
            role="switch"
            className="sidebar-search-scope"
            aria-label={t('common:sidebar.allProjects')}
            aria-checked={sessionScope === 'all'}
            title={`${t('common:sidebar.searchScope')}: ${scopeLabel}`}
            onClick={() => setSessionScope((scope) => scope === 'project' ? 'all' : 'project')}
          >
            <span>{t(sessionScope === 'project' ? 'common:sidebar.scopeProject' : 'common:sidebar.scopeAll')}</span>
            <span className="sidebar-search-scope-track" aria-hidden />
          </button>
        </div>
        <div className="mt-2 flex items-center gap-1" role="group" aria-label={t('common:sidebar.filterAll')}>
          {(
            [
              { id: 'all' as const, label: t('common:sidebar.filterAll'), count: 0 },
              { id: 'running' as const, label: t('common:sidebar.filterRunning'), count: runningCount },
              { id: 'attention' as const, label: t('common:sidebar.filterAttention'), count: attentionCount },
            ]
          ).map((item) => {
            const active = statusFilter === item.id
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setStatusFilter(item.id)}
                className={cn(
                  'flex flex-1 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors',
                  active
                    ? 'bg-[var(--bg-active)] text-foreground shadow-[0_0_0_0.5px_var(--border)]'
                    : 'text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground',
                )}
              >
                <span className="truncate">{item.label}</span>
                {item.count > 0 ? (
                  <span className="shrink-0 rounded-full bg-primary/12 px-1 text-[10px] leading-tight tabular-nums text-primary">
                    {item.count}
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      </div>
      {filterActive && !visiblePaths.length && !visibleSandboxes.length && (
        <div className="px-4 py-6 text-center text-xs text-foreground-secondary">
          <p>{searchActive ? t('common:sidebar.noResults') : t('common:sidebar.filterEmpty')}</p>
          <button
            type="button"
            className="workbench-button mt-2"
            onClick={() => {
              setSessionQuery('')
              setStatusFilter('all')
            }}
          >
            {searchActive ? t('common:sidebar.clearSearch') : t('common:sidebar.clearFilter')}
          </button>
        </div>
      )}

      <div className="px-3 pt-2" hidden={filterActive && visibleSandboxes.length === 0}>
        <div className="sidebar-section-head">
          <button
            type="button"
            onClick={() => setSectionOpen(!sectionOpen)}
            className="sidebar-section-hit flex min-w-0 flex-1 items-center gap-1 px-1 py-0.5 text-left"
            aria-expanded={sectionOpen}
          >
            <ChevronRight
              className="chevron-expand h-3 w-3 shrink-0 text-foreground-secondary/80"
              data-open={sectionOpen ? 'true' : 'false'}
            />
            <span className="sidebar-section-title">
              {t('common:sidebar.conversations')}
            </span>
            <span className="text-[10px] tabular-nums text-foreground-secondary/60">{sandboxes.length}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleNewSandboxDialog()}
            title={t('sidebar.newTempChat')}
            aria-label={t('sidebar.newTempChat')}
            className="sidebar-section-action"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        </div>
        <SidebarAnimatedCollapse open={searchActive || sectionOpen}>
          <div className="px-0.5">
            {ephemeralSandboxDraft && (
              <div className="nav-row nav-row-active relative mb-0.5 flex min-h-[36px] items-center gap-2 rounded-lg px-3 py-1.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] text-foreground">{t('sidebar.newChat')}</div>
                </div>
              </div>
            )}
            {sandboxes.length === 0 && !ephemeralSandboxDraft ? (
              <p className="px-3 py-2 text-[12px] text-foreground-secondary/80">{t('sidebar.clickToAdd')}</p>
            ) : (
              visibleSandboxes.map((box) => (
                <SandboxDialogRow
                  key={box.path}
                  box={box}
                  active={box.path === currentWorkspace && !ephemeralSandboxDraft}
                  onOpen={() => void openSandboxDialog(box)}
                  onContextMenu={(e) => sandboxMenu.open(e, box.path, box.label)}
                />
              ))
            )}
          </div>
        </SidebarAnimatedCollapse>
      </div>

      <SandboxContextMenuPortal menu={sandboxMenu.menu} onClose={sandboxMenu.close} onListChange={refreshSandboxes} />
      <SessionContextMenuPortal
        menu={sessionMenu.menu}
        onClose={sessionMenu.close}
        onSessionsChange={refreshSessionsAfterMutation}
        onSessionRenamed={applySessionRenamed}
        onSessionRemoved={applySessionRemoved}
      />
      <ProjectContextMenuPortal
        menu={projectMenu.menu}
        onClose={projectMenu.close}
        onListChange={handleProjectListChange}
        onHide={hideProjects}
        onViewArchive={(path) => setArchiveScope({ path })}
      />

      <div className="mt-3 px-3" hidden={filterActive && visiblePaths.length === 0}>
        <div className="sidebar-section-head">
          <span className="sidebar-section-title flex-1 px-1">{t('common:sidebar.projects')}</span>
          {/* 项目排序 / 对话名跟随最新消息两个开关已经搬到 设置 → 侧栏：
              嵌在这个只有 14px 高的标题行里既看不清图标也看不出开关状态。 */}
          <button type="button" className="sidebar-section-action project-tool" title={t('common:sidebar.manageHiddenProjects', { count: hiddenProjects.length })} aria-label={t('common:sidebar.manageHiddenProjects', { count: hiddenProjects.length })} aria-haspopup="dialog" onClick={() => setHiddenOpen(true)}><EyeOff size={15} />{hiddenProjects.length > 0 && <span className="project-hidden-dot" />}</button>
          {/* Projects come from opening a folder; refreshing lives in the top-right reload button. */}
          <button
            type="button"
            data-open-project=""
            className="sidebar-section-action"
            onClick={onOpenProject}
            title={openProjectLabel}
            aria-label={openProjectLabel}
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        </div>
        {archiveScope && (
          <SessionArchiveDialog
            workspacePath={archiveScope.path}
            projectName={(path) => resolveProjectDisplayName(projectDisplayNames, path, diskProjectName(path))}
            onClose={() => setArchiveScope(null)}
            onChanged={(workspaceId) => {
              // 归档里可能有别的项目的对话：按回调带回来的项目强制重拉，
              // 否则侧栏会先闪回改动前的旧列表。
              void refreshWorkspaceSessionLists({
                workspaceIds: [workspaceId, currentWorkspace].filter((path): path is string => !!path),
                force: true,
              })
            }}
          />
        )}
        {trashOpen && (
          <SessionTrashDialog
            projectName={(path) => resolveProjectDisplayName(projectDisplayNames, path, diskProjectName(path))}
            onClose={() => setTrashOpen(false)}
            onChanged={(workspaceId) => {
              void refreshWorkspaceSessionLists({
                workspaceIds: [workspaceId, currentWorkspace].filter((path): path is string => !!path),
                force: true,
              })
            }}
          />
        )}
        {hiddenOpen && <HiddenProjectsDialog paths={hiddenProjects} name={(path) => resolveProjectDisplayName(projectDisplayNames, path, diskProjectName(path))} onRestore={restoreProject} onClose={() => setHiddenOpen(false)} />}
        {worktrees.failed && <div role="status" className="px-3 pb-2 text-xs text-foreground-secondary">{t('common:sidebar.worktreeReadFailed')}</div>}
        {worktrees.missingPaths.size > 0 && (
          <div role="status" className="mx-1 mb-2 flex items-center gap-2 rounded-md border border-dashed border-border/60 px-2 py-1.5 text-[11px] leading-snug text-foreground-secondary">
            <span className="min-w-0 flex-1">{t('common:sidebar.projectsPathMissing', { count: worktrees.missingPaths.size })}</span>
            <button type="button" className="workbench-icon shrink-0" onClick={() => worktrees.refresh()}>
              {t('common:sidebar.recheck')}
            </button>
          </div>
        )}
        {diskPaths.length === 0 ? (
          <button type="button" onClick={onOpenProject}
            className="mx-1 flex w-[calc(100%-0.5rem)] items-center gap-2 rounded-md border border-dashed border-border/70 px-3 py-2.5 text-left text-[12px] text-foreground-secondary hover:border-border hover:text-foreground">
            <FolderOpen className="h-4 w-4 shrink-0" />
            <span>{t('common:sidebar.openFolderEmpty')}</span>
          </button>
        ) : (
          projectGroups.map((group) => {
            const projects = group.projects.filter((project) => visiblePaths.includes(project.path))
            if (!projects.length) return null
            if (!group.repositoryPath) return projects.map((project) => renderProject(project, false, undefined, undefined, projectKey(group)))
            const name = resolveProjectDisplayName(
              projectDisplayNames,
              group.repositoryPath,
              diskProjectName(group.repositoryPath),
              { isRepositoryGroup: true },
            )
            const open = filterActive || (repositoryOpen[group.key] ?? group.key === activeRepository)
            const groupPaths = group.projects.map((p) => p.path)
            const groupAttention = aggregateSessionsAttention(
              group.projects.flatMap((p) => mergedSessionsByWorkspace[workspacePathKey(p.path)] || []),
              sessionAttention,
            )
            return <div key={group.key} className="sidebar-repository-group sidebar-project-card" role="group" aria-label={name} data-repository={group.repositoryPath}>
              <div className="sidebar-project-header sidebar-drop-target" {...(!filterActive ? projectDrag.target(projectKey(group), 'projects') : {})}
                draggable={!filterActive} onDragStart={(event) => projectDrag.start(event, projectKey(group), 'projects')} onDragEnd={projectDrag.end}>
              <button
                type="button"
                className="sidebar-repository-hit flex min-h-[36px] w-full min-w-0 items-center gap-1 rounded-md pr-1 text-left hover:bg-[var(--bg-hover)]"
                aria-expanded={open}
                title={`${name}\n${group.repositoryPath}`}
                onClick={() => setRepositoryOpen((previous) => ({ ...previous, [group.key]: !open }))}
                onContextMenu={(event) =>
                  projectMenu.open(event, group.repositoryPath!, name, {
                    isRepositoryGroup: true,
                    repositoryPath: group.repositoryPath!,
                    groupPaths,
                  })
                }
              >
                <span className="sidebar-project-toggle inline-flex h-8 shrink-0 items-center justify-center">
                  <ChevronRight className="chevron-expand h-3.5 w-3.5 shrink-0 text-foreground-secondary/80" data-open={open ? 'true' : 'false'} />
                </span>
                <span className="sidebar-project-name flex-1 truncate">{name}</span>
                {!open && groupAttention !== 'idle' ? (
                  <SessionAttentionDot attention={groupAttention} className="mr-0.5 shrink-0" />
                ) : null}
                <span
                  className="ml-0.5 inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center text-[11px] tabular-nums text-foreground-secondary"
                  title={t('common:sidebar.worktreeCount', { count: group.projects.length })}
                >
                  {group.projects.length}
                </span>
              </button>
              </div>
              <SidebarAnimatedCollapse open={open}>
                <div className="px-1.5 pt-1">
                  {projects.map((project) =>
                    renderProject(
                      project,
                      true,
                      group.repositoryPath,
                      groupPaths.filter((p) => !workspacePathsEqual(p, project.path)),
                    ),
                  )}
                </div>
              </SidebarAnimatedCollapse>
            </div>
          })
        )}
      </div>
    </div>
  )
}
