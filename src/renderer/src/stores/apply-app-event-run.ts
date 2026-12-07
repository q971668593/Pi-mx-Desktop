import { isAbortQueueIgnoreActive, isAbortUiHoldActive } from '@renderer/lib/abort-ui-hold'
import { isViewingWorkerBoundSession } from '@renderer/lib/session-worker-sync'
import { alertTrace } from '@renderer/lib/alert-trace'
import { recordTokenSpeedSample } from '@renderer/lib/token-speed-stats'
import { takeStreamActiveMs } from '@renderer/lib/token-stream-clock'
import type { RunEvent, StoreApi } from '@renderer/stores/apply-app-event-types'
import { flushStreamPendingSync } from '@renderer/stores/ui-store-stream'
import { eventSessionFile } from '@renderer/stores/apply-app-event-background'

/** 上一次已采样速率的 runId：一次 run 可能先 cancelled 再 idle 两次结算，只记一次。 */
let lastSpeedSampleRunId: string | null = null

/**
 * Whether a run.idle should be ignored as "too early" (race before agent_start).
 *
 * pi-tui treats AgentSession completion as authoritative (`agent_end` without willRetry /
 * `!isStreaming`). Renderer must not block idle forever on empty optimistic assistant
 * placeholders (tool-only turns leave empty `opt-asst-*` rows).
 *
 * Only suppress idle while we still have *local* outbound bootstrap and the worker has
 * never attached a real run id for this turn.
 */
export function shouldSuppressPrematureRunIdle(state: {
  optimisticPendingUserText: string | null
  agentTurnBootstrapping: boolean
  runState: { activeRunId?: string; status: string }
}): boolean {
  const waitingOnLocalSend =
    state.optimisticPendingUserText != null || state.agentTurnBootstrapping === true
  if (!waitingOnLocalSend) return false
  // Worker already started a real agent turn → idle is completion, not a race.
  if (state.runState.activeRunId) return false
  return true
}

function markViewIdle(state: ReturnType<StoreApi['get']>): void {
  const viewFile = state.historySessionFile
  const liveSnap = state.workerLiveSnapshot
  if (!liveSnap.sessionFile || !viewFile || liveSnap.sessionFile === viewFile) {
    state.setWorkerLiveSnapshot({
      sessionId: state.currentSessionId ?? liveSnap.sessionId,
      sessionFile: viewFile ?? liveSnap.sessionFile,
      status: 'idle',
    })
  }
}

export function handleRun(event: RunEvent, api: StoreApi): boolean {
  const state = api.get()
  if (event.phase === 'started' || event.phase === 'running') {
    // Visible-route handler: still refuse to apply if event names a different session
    // (route bugs / unscoped events must not re-light the viewed session).
    const viewFile = state.historySessionFile
    const evFile = (event as { sessionFile?: string }).sessionFile
    const eventSessionFile = evFile || viewFile
    if (isAbortUiHoldActive(eventSessionFile)) return false
    if (
      event.phase === 'running' &&
      isAbortQueueIgnoreActive(eventSessionFile)
    ) {
      return false
    }
    if (viewFile && evFile && !isViewingWorkerBoundSession(viewFile, evFile)) {
      return false
    }

    const isNewRun = state.runState.status !== 'running' || state.runState.activeRunId !== event.runId
    const runPatch: Record<string, unknown> = {
      status: 'running',
      activeRunId: event.runId,
      startTime: isNewRun || state.runState.startTime == null ? event.timestamp : state.runState.startTime,
      ...(isNewRun ? { firstOutputDelayMs: undefined, usage: undefined, runOutputTokens: 0, toolCount: 0, errorCount: 0 } : {}),
      ...(event.usage ? {
        usage: event.usage,
        runOutputTokens: (isNewRun ? 0 : state.runState.runOutputTokens ?? 0) + event.usage.output,
      } : {}),
    }
    const metaPatch: { model?: string; thinkingLevel?: string } = {}
    if (event.model?.trim()) metaPatch.model = event.model
    if (event.thinkingLevel?.trim()) metaPatch.thinkingLevel = event.thinkingLevel
    if (Array.isArray(event.availableThinkingLevels)) {
      runPatch.availableThinkingLevels = event.availableThinkingLevels
    }
    state.setRunState({ ...runPatch, ...metaPatch })
    if (Object.keys(metaPatch).length > 0) {
      void import('@renderer/lib/session-display-meta').then(({ commitSessionDisplayMeta }) => {
        commitSessionDisplayMeta(viewFile ?? evFile, metaPatch)
      })
    }
    const snap = state.workerLiveSnapshot
    if (viewFile) {
      // Always pin worker snap to the *viewed* session when we accept a visible run.
      state.setWorkerLiveSnapshot({
        sessionId: state.currentSessionId ?? snap.sessionId,
        sessionFile: viewFile,
        status: 'running',
      })
    }
    return true
  }
  if (event.phase === 'idle' || event.phase === 'cancelled') {
    flushStreamPendingSync(api.get, api.set)
    alertTrace(`run event ${event.phase}`, {
      runId: event.runId,
      statusBefore: state.runState.status,
      startTime: state.runState.startTime,
    })
    const s = api.get()
    if (shouldSuppressPrematureRunIdle(s)) {
      alertTrace('run idle suppressed (local outbound not yet bound to worker run)', {
        optimistic: !!s.optimisticPendingUserText,
        bootstrapping: s.agentTurnBootstrapping,
      })
      return true
    }
    // Authoritative completion (pi agent_end / !isStreaming): clear all local turn markers.
    api.set({
      optimisticPendingUserText: null,
      agentTurnBootstrapping: false,
      streamingAssistantId: null,
    })
    // Compaction always finishes before the run settles; a lost compaction_end
    // event (worker crash) must not leave the badge stuck. 只清本会话的压缩标志
    const settledFile = eventSessionFile(event)
    api.get().setCompactingSession(settledFile ?? null, false)
    const rs = api.get().runState
    const wasActive = rs.status === 'running' || rs.status === 'failed'
    const prevRun = rs.activeRunId
    const durationMs = rs.startTime ? Math.max(0, Date.now() - rs.startTime) : rs.lastRunDurationMs
    // 写字耗时：正文实际往外冒的时间（工具调用不算）；拿不到时退回整轮耗时。
    const streamMs = takeStreamActiveMs()
    const writeMs = streamMs > 0 ? streamMs : durationMs
    // 结算时把这次真实速率记成样本：下一次碰上「没有 usage / 耗时不足」的 run 时，
    // 状态栏和 Run 面板就能用样本平均给出一个大致速度，而不是一条横线。
    // 一次 run 可能结算两次（点 Stop 时先 cancelled 再 idle），而 setRunState 不清 startTime，
    // 第二次会用「更长的耗时 ÷ 同一批 token」记成更慢的样本，把平均值系统性拉低。
    // 所以只在本会话还处于 running/failed 时采样，并按 runId 去重。
    const sampleKey = event.runId ? String(event.runId) : null
    if (wasActive && (sampleKey === null || sampleKey !== lastSpeedSampleRunId)) {
      lastSpeedSampleRunId = sampleKey
      recordTokenSpeedSample(rs.runOutputTokens, writeMs)
    }
    state.setRunState({
      status: 'idle',
      lastRunId: prevRun ?? rs.lastRunId,
      lastRunDurationMs: durationMs,
      lastRunWriteMs: writeMs,
      activeRunId: undefined,
      activeTool: undefined,
      activeToolStatus: undefined,
      // 结算后清掉 startTime，避免下一次结算把整段时间重复算进 durationMs。
      startTime: undefined,
    })
    markViewIdle(state)
    state.clearPendingQueue()
    state.pruneEmptyAssistantBubbles()
    void import('@renderer/lib/extension-ui-tool-sync').then((m) => m.reconcileAllStaleInteractiveToolRows())
    // run 结束后刷新会话列表：侧栏的「N 分钟前」是用户最后发送时间，不随 AI 继续输出而跳动，
    // 而磁盘写入发生在 run 期间，所以结算后补一次刷新才能拿到真实值。
    void import('@renderer/lib/refresh-workspace-session-lists').then((m) =>
      m.refreshWorkspaceSessionLists(
        event.workspaceId ? { workspaceIds: [String(event.workspaceId)] } : undefined,
      ),
    )
    if (event.phase === 'idle' && wasActive && rs.startTime && durationMs != null && durationMs >= 800) {
      alertTrace('run_idle visible settle', { durationMs })
    }
    return true
  }
  if (event.phase === 'failed') {
    flushStreamPendingSync(api.get, api.set)
    state.setRunState({ status: 'failed' })
    const viewFile = state.historySessionFile
    const liveSnap = state.workerLiveSnapshot
    if (!liveSnap.sessionFile || !viewFile || liveSnap.sessionFile === viewFile) {
      state.setWorkerLiveSnapshot({
        sessionId: state.currentSessionId ?? liveSnap.sessionId,
        sessionFile: viewFile ?? liveSnap.sessionFile,
        status: 'failed',
      })
    }
  } else if (event.phase === 'state') {
    const viewFile = state.historySessionFile
    const evFile = (event as { sessionFile?: string }).sessionFile
    // Only apply model/thinking from the viewed session (or unscoped events).
    if (viewFile && evFile && !isViewingWorkerBoundSession(viewFile, evFile)) {
      return false
    }
    const patch: { model?: string; thinkingLevel?: string } = {}
    if (event.model !== undefined) {
      // Empty model from bound runtime clears stale JSONL/display model.
      patch.model = event.model ? String(event.model) : undefined
    }
    if (event.thinkingLevel !== undefined) patch.thinkingLevel = event.thinkingLevel
    const modelChanged = event.model !== undefined && patch.model !== state.runState.model
    if (Object.keys(patch).length > 0 || Array.isArray(event.availableThinkingLevels)) state.setRunState({
      ...patch,
      ...(modelChanged && event.thinkingLevel === undefined ? { thinkingLevel: undefined } : {}),
      ...(modelChanged || Array.isArray(event.availableThinkingLevels) ? { availableThinkingLevels: event.availableThinkingLevels } : {}),
    })
    const fallback = (event as { modelFallbackMessage?: string }).modelFallbackMessage
    void import('@renderer/lib/session-display-meta').then((m) => {
      // Live runtime state is the freshest source: remember it and supersede slower refreshes.
      if (Object.keys(patch).length > 0) m.commitSessionDisplayMeta(viewFile ?? evFile, patch)
      if (fallback) m.notifyModelFallback(fallback)
    })
  }
  if (event.usage) state.setRunState({ usage: event.usage })
  if (event.toolStats) {
    state.setRunState({ toolCount: event.toolStats.total, errorCount: event.toolStats.failed })
  }
  return true
}
