import type { AdapterWidgetProjection } from '@shared/adapter-widget'
import type { AppEvent } from '@shared/app-events'
import type { ToolCallDetail } from '@shared/tool-call-detail'
import type { RightPanelCatalogItem, RightPanelPrefs } from '@shared/right-panels'
import type { WorkerLiveSnapshot } from '@renderer/lib/session-worker-sync'
import type { SessionAttention } from '@renderer/lib/session-attention'
import type { SubagentSessionGroup } from '@renderer/lib/subagent-session-types'
import type { SessionState } from '@renderer/stores/session-state'

export interface SessionItem {
  sessionId: string
  sessionFile?: string
  parentSessionFile?: string
  /** Source session this one was forked/cloned from (listed flat, not nested). */
  forkedFromSessionFile?: string
  title: string
  firstMessage?: string
  workspaceId?: string
  updatedAt: number
  messageCount?: number
  modelId: string
}

/** Tool row in timeline (looser than TimelineItem for display pipeline). */
export type ToolTimelineItem = {
  id: string
  type?: string
  toolName?: string
  toolCallId?: string
  toolPhase?: string
  toolOutput?: string
  toolDetails?: unknown
  toolDetail?: ToolCallDetail
  toolArgs?: unknown
  toolStatusLine?: string
  extensionUiSuspended?: boolean
  /** 这条工具行当前挂着的扩展 UI 请求（ask_user_question 的行内小卡按它匹配） */
  extensionUiRequestId?: string
  runId?: string
  turnId?: string
  isError?: boolean
  timestamp?: number
}

export interface TimelineItem {
  id: string
  type: 'user-message' | 'assistant-message' | 'tool-call' | 'compaction' | 'error' | 'slash' | 'shell'
  text?: string
  thinkingText?: string
  thinkingDuration?: number
  toolName?: string
  toolCallId?: string
  toolPhase?: string
  toolOutput?: string
  toolDetails?: unknown
  toolDetail?: ToolCallDetail
  toolArgs?: unknown
  toolStatusLine?: string
  extensionUiSuspended?: boolean
  extensionUiRequestId?: string
  runId?: string
  turnId?: string
  isError?: boolean
  slashCommand?: string
  slashStatus?: 'dispatched' | 'ok' | 'error' | 'info'
  /** `shell` 行（用户输入的 `!`/`!!` 命令）：退出码、被用户中止、不进模型上下文。 */
  shellExitCode?: number | null
  shellCancelled?: boolean
  shellExcluded?: boolean
  errorKind?: 'error' | 'aborted' | 'retry'
  sessionEntryId?: string
  /** Force-quit / abort mid-stream — empty or partial assistant leaf */
  incomplete?: boolean
  stopReason?: string
  attachments?: { path: string; name: string; kind: string }[]
  segments?: Array<
    | { type: 'text'; text: string }
    | {
        type: 'file'
        attachment: {
          path: string
          name: string
          kind: string
          line?: number
          endLine?: number
          snippet?: string
        }
      }
    | { type: 'clipboard-image'; path: string; name: string }
  >
  timestamp: number
}

export interface FileChange {
  path: string
  source: string
  changeType: string
  turnId?: string
  runId?: string
}

/** One pi auto-retry wait: which attempt, out of how many, and what failed. */
export interface SessionRetryInfo {
  attempt: number
  maxAttempts: number
  errorMessage: string
  /** When the retry was scheduled (ms epoch); the next request starts after delayMs. */
  startedAt: number
  delayMs: number
}

export interface RunState {
  status: 'idle' | 'running' | 'failed'
  activeRunId?: string
  lastRunId?: string
  model?: string
  thinkingLevel?: string
  /** Levels the current model supports; undefined = unknown (show all). */
  availableThinkingLevels?: string[]
  startTime?: number
  lastRunDurationMs?: number
  /** 本轮正文实际往外冒的时间（毫秒）：只累计写字，工具调用和等待不算。速度都按它算。 */
  lastRunWriteMs?: number
  /** Output tokens reported by the model across assistant turns in this run. */
  runOutputTokens?: number
  /** Time from the turn start to the first assistant content delta. */
  firstOutputDelayMs?: number
  usage?: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    cost: number
  }
  toolCount: number
  errorCount: number
  activeTool?: string
  activeToolStatus?: string
}

/** Slice of UIState used by AppEvent application */
export interface AppEventStoreSlice {
  currentSessionId: string | null
  workerLiveSnapshot: WorkerLiveSnapshot
  timelineItems: TimelineItem[]
  streamingAssistantId: string | null
  runState: RunState
  fileChanges: FileChange[]
  optimisticPendingUserText: string | null
  agentTurnBootstrapping: boolean
  pendingSteering: string[]
  pendingFollowUp: string[]
  rightPanelCatalog: RightPanelCatalogItem[]
  rightPanelPrefs: RightPanelPrefs
}

export interface UIState {
  currentWorkspace: string | null
  workspaceFileToOpen: {
    workspaceRoot: string
    rel: string
    line?: number
    gitDiff?: { patch: string; staged: boolean; status: string }
  } | null
  recentProjects: string[]
  /**
   * 侧栏隐藏的项目 / 工作副本路径。事实源在主进程 hiddenWorktrees，这里只是缓存副本：
   * 重新打开（添加）同一个项目时主进程会自动解除隐藏，渲染进程不会再自己留一份坑。
   */
  hiddenProjects: string[]
  setHiddenProjects: (paths: string[]) => void
  projectDisplayNames: Record<string, string>
  setWorkspace: (path: string | null) => void
  ephemeralSandboxDraft: boolean
  pendingNewSessionPlaceholder: boolean
  clearEphemeralSandboxDraft: () => void
  clearPendingNewSessionPlaceholder: () => void
  sessions: SessionItem[]
  /** The directory whose list has loaded, including a successful empty result. */
  sessionsWorkspace: string | null
  currentSessionId: string | null
  setSessions: (s: SessionItem[], workspaceId?: string | null) => void
  setCurrentSession: (id: string | null) => void
  loadHistoryItems: (items: TimelineItem[]) => void
  prependHistoryItems: (items: TimelineItem[]) => void
  historyTotalCount: number
  historyLoadedCount: number
  historySessionFile: string | null
  historyLoading: boolean
  setHistoryMeta: (total: number, loaded: number, sessionFile: string | null) => void
  setHistoryLoading: (v: boolean) => void
  subagentSessionGroup: SubagentSessionGroup | null
  setSubagentSessionGroup: (group: SubagentSessionGroup | null) => void
  timelineItems: TimelineItem[]
  streamingAssistantId: string | null
  appendTimeline: (item: TimelineItem) => void
  insertTimelineBefore: (beforeId: string, item: TimelineItem) => void
  updateTimelineItem: (id: string, patch: Partial<TimelineItem>) => void
  appendDeltaToStreamingAssistant: (delta: string) => void
  appendThinkingDelta: (delta: string) => void
  setStreamingAssistantFinalText: (text: string) => void
  pruneEmptyAssistantBubbles: () => void
  clearTimeline: () => void
  runState: RunState
  setRunState: (patch: Partial<RunState>) => void
  /** 压缩进行中的会话，按规范化 sessionFile 键控（A 的压缩状态不得串到 B） */
  compactingSessions: Record<string, boolean>
  setCompactingSession: (sessionFile: string | null, active: boolean) => void
  /** pi 正在自动重试失败请求的会话（键同 compactingSessions）；无重试时不存在该键 */
  retryingSessions: Record<string, SessionRetryInfo>
  setRetryingSession: (sessionFile: string | null, info: SessionRetryInfo | null) => void
  workerLiveSnapshot: WorkerLiveSnapshot
  setWorkerLiveSnapshot: (snap: WorkerLiveSnapshot) => void
  fileChanges: FileChange[]
  addFileChange: (fc: FileChange) => void
  clearFileChanges: () => void
  composerPrefill: string | null
  /** replace = overwrite input; append = add after existing draft */
  composerPrefillMode: 'replace' | 'append'
  setComposerPrefill: (text: string | null) => void
  /** Append snippet to composer (line refs, etc.) without wiping the draft */
  appendComposerPrefill: (text: string) => void
  activePanel: string
  setActivePanel: (p: string) => void
  /** 从对话里主动打开某个右侧面板：该面板在设置里被关掉时也先就地启用再切过去。 */
  focusRightPanel: (p: string) => void
  rightPanelCatalog: RightPanelCatalogItem[]
  rightPanelPrefs: RightPanelPrefs
  /**
   * 本次运行内被 focusRightPanel 主动打开的面板（设置里原本是关的）。
   * 只存运行时：applyRightPanelRuntime 用主进程配置覆盖 prefs 时要把这些重新并回去，
   * 否则切 workspace / 保存设置后正在看的面板会被弹回 files。
   */
  rightPanelForced: Record<string, true>
  rightPanelOrder: string[]
  applyRightPanelRuntime: (catalog: RightPanelCatalogItem[], prefs: RightPanelPrefs, order?: string[]) => void
  rewindKey: string
  rewindCheckpoints: Array<{ id: string; trigger: string; description?: string; branch: string; timestamp: number }>
  rewindTreeNodes: Array<{ id: string; depth: number; label?: string; entryType: string; isLeaf: boolean }>
  rewindWorkerBound: boolean
  rewindLoadingCheckpoints: boolean
  rewindLoadingTree: boolean
  rewindTreeError?: string
  setRewindMeta: (patch: Partial<{
    rewindKey: string
    checkpoints: UIState['rewindCheckpoints']
    treeNodes: UIState['rewindTreeNodes']
    workerBound: boolean
    loadingCheckpoints: boolean
    loadingTree: boolean
    treeError: string
  }>) => void
  theme: 'light' | 'dark' | 'system'
  setTheme: (t: 'light' | 'dark' | 'system') => void
  /** sessionFile → running (sidebar spinner) */
  sessionRuntimeRunning: Record<string, boolean>
  sessionWaitingUi: Record<string, boolean>
  sessionSettledUnseen: Record<string, boolean>
  sessionDelegatesWaiting: Record<string, number>
  sessionAttention: Record<string, SessionAttention>
  setSessionRuntimeRunning: (sessionFile: string, running: boolean) => void
  setSessionWaitingUi: (sessionFile: string, waiting: boolean) => void
  markSessionSettled: (sessionFile: string) => void
  markSessionViewed: (sessionFile: string) => void
  reconcileSessionRuntimeIdle: (sessionFile: string) => void
  /** Bulk-refresh live delegate counts per session (normalized keys); sessions absent from the map are idle. */
  setSessionDelegatesWaiting: (counts: Record<string, number>) => void
  /**
   * Session-scoped tool row expand memory (toolCallId → expanded).
   * Display-only; not persisted across app restarts.
   */
  toolExpandBySession: Record<string, Record<string, boolean>>
  setToolCallExpanded: (toolCallId: string, expanded: boolean | null) => void
  getToolCallExpanded: (toolCallId: string) => boolean | undefined
  timelineMaxAutoExpandedTools: number
  setTimelineMaxAutoExpandedTools: (n: number) => void
  timelineVisibleTurns: number
  setTimelineVisibleTurns: (n: number) => void
  sidebarWidth: number
  setSidebarWidth: (w: number) => void
  sidebarCollapsed: boolean
  toggleSidebar: () => void
  rightPanelWidth: number
  setRightPanelWidth: (w: number) => void
  rightPanelCollapsed: boolean
  /** Keep a column of panel icons while the right panel is collapsed (default: off, nothing shows). */
  rightPanelRailIcons: boolean
  setRightPanelRailIcons: (on: boolean) => void
  rightPanelExpandedOnNarrow: boolean
  toggleRightPanel: () => void
  revealRightPanel: () => void
  filesPreviewChatExpand: boolean
  /** Built-in browser fills the chat column (mutually exclusive with filesPreviewChatExpand). */
  browserChatExpand: boolean
  lastModel: string | null
  lastThinking: string | null
  rememberModel: (model: string) => void
  rememberThinking: (level: string) => void
  pendingExtensionConfig: string | null
  requestExtensionConfig: (pluginName: string | null) => void
  modelPickerOpen: boolean
  setModelPickerOpen: (open: boolean) => void
  thinkingPickerOpen: boolean
  setThinkingPickerOpen: (open: boolean) => void
  optimisticPendingUserText: string | null
  agentTurnBootstrapping: boolean
  /**
   * What the optimistic reply placeholder is waiting on while `agentTurnBootstrapping`:
   * 'starting' = creating the session / worker for a first message, 'sending' = prompt dispatched,
   * waiting for the model. Ignored once bootstrapping ends.
   */
  pendingTurnStage: 'starting' | 'sending' | null
  setPendingTurnStage: (stage: 'starting' | 'sending' | null) => void
  pendingSteering: string[]
  pendingFollowUp: string[]
  setPendingQueue: (steering: string[], followUp: string[]) => void
  clearPendingQueue: () => void
  composerWidget: AdapterWidgetProjection | null
  adapterWidgetExpandedBySession: Record<string, boolean>
  setComposerWidget: (state: AdapterWidgetProjection | null) => void
  toggleAdapterWidget: (key: string) => void
  /** Conversation state per session (normalized sessionFile or a draft key). */
  sessionStates: Record<string, SessionState>
  /** Key of the session the view shows; the top-level session fields mirror its entry. */
  viewSessionKey: string | null
  /**
   * The viewed draft (new chat / sandbox) became a real session: move its state to that session's
   * key and point the view at it, in one write.
   */
  promoteViewSession: (target: { sessionId: string; sessionFile: string }) => void
  /** Install a previously captured session state as the viewed session's state. */
  adoptViewSessionState: (state: SessionState) => void
  /**
   * Patch one session's run state (by session file or session key), whether or not it is visible.
   * Async results (model/thinking confirmations, meta refreshes) use this with the key they were
   * started for, so a switch while they await can never land them on another session.
   */
  setSessionRunState: (session: string, patch: Partial<RunState>) => void
  processEvent: (event: AppEvent) => void
}
