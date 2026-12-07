import { randomUUID } from 'node:crypto'
import { beginTurnFileSnapshot, finishTurnFileSnapshot, resetTurnFileSnapshots } from './worker-turn-file-snapshots.js'
import { MAX_GOAL_CRITERIA, parseGoalProgress } from '@shared/session-goal'
import type { AgentSession, AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import type { AppEvent, CompletionEvent } from '@shared/app-events'
import { sanitizeCompletionPreview, COMPLETION_BODY_MAX, COMPLETION_TITLE_MAX } from '@shared/completion-preview'
import { assistantStreamDeltaFromMessageUpdate } from '@shared/pi-message-update'
import { takeStreamUpdate } from '@shared/stream-merge'
import {
  extractTextFromPiMessage,
  normalizeUserMessageDisplayText,
  piUsageTotals,
  type PiCompactionEndResult,
  type PiSessionMessage,
} from '@shared/worker-message'
import { resolveInteractByTool } from '../extension-compat/adapter-loader.js'
import { extractJsonPath, extractStatusFromOutput } from '../extension-compat/json-path.js'
import { extractCodemodeArgField, parseCodemodeCalls } from '@shared/tool-call-detail'
import { enrichToolChildSessionFiles } from '../extension-compat/tool-child-session.js'
import type { DesktopUIBridge } from './desktop-ui-bridge.js'
import { lastAssistantFromMessages } from './session-event-helpers.js'
import { sendToMain } from './worker-transport.js'

export type SessionEventDeps = {
  baseEvent: () => Record<string, unknown>
  emit: (event: AppEvent) => void
  getSession: () => AgentSession | null
  getSessionModelKey: () => string | undefined
  getUiBridge: () => DesktopUIBridge | null
  captureAdapterTool?: (toolName: string, payload: unknown) => void
  isAgentTurnActive: () => boolean
  setAgentTurnActive: (v: boolean) => void
  setPromptPreflightActive: (value: boolean) => void
  setCurrentRunId: (id: string) => void
  setCurrentTurnId: (id: string) => void
  nextSeq: () => number
}

type PendingTerminalError = {
  text: string
  kind: 'error' | 'aborted' | 'retry'
  stopReason: string
}

let assistantTextSnapshot = ''
let assistantThinkingSnapshot = ''
let pendingTerminalError: PendingTerminalError | null = null
let lastUserPreview = ''
let lastAssistantPreview = ''
let runStartedAt = 0
let queuedSteering = 0
let queuedFollowUp = 0

export function resetSessionEventTracking(): void {
  resetTurnFileSnapshots()
  assistantTextSnapshot = ''
  assistantThinkingSnapshot = ''
  pendingTerminalError = null
}

export function resetCompletionTurnTracking(): void {
  lastUserPreview = ''
  lastAssistantPreview = ''
  runStartedAt = 0
  queuedSteering = 0
  queuedFollowUp = 0
}

function terminalErrorFromAssistant(
  message: PiSessionMessage | null | undefined,
): PendingTerminalError | null {
  if (!message || (message.stopReason !== 'error' && message.stopReason !== 'aborted')) return null
  const aborted = message.stopReason === 'aborted'
  return {
    text: String(message.errorMessage || (aborted ? 'Request was aborted.' : 'Agent request failed.')),
    kind: aborted ? 'aborted' : 'error',
    stopReason: message.stopReason,
  }
}

function emitSettledRun(deps: SessionEventDeps): void {
  const terminalError = pendingTerminalError
  const base = deps.baseEvent()
  const promptPreview = sanitizeCompletionPreview(lastUserPreview, COMPLETION_TITLE_MAX)
  const responsePreview = sanitizeCompletionPreview(
    terminalError?.text || lastAssistantPreview || assistantTextSnapshot,
    COMPLETION_BODY_MAX,
  )
  const durationMs = runStartedAt > 0 ? Math.max(0, Date.now() - runStartedAt) : undefined
  const queueBusy = queuedSteering > 0 || queuedFollowUp > 0
  const goalProgress = parseGoalProgress(lastAssistantPreview || assistantTextSnapshot, MAX_GOAL_CRITERIA)
  deps.setAgentTurnActive(false)
  deps.setPromptPreflightActive(false)
  pendingTerminalError = null
  assistantTextSnapshot = ''
  assistantThinkingSnapshot = ''

  queueMicrotask(() => {
    if (terminalError) {
      deps.emit({
        ...base,
        type: 'agent_error',
        text: terminalError.text,
        kind: terminalError.kind,
        stopReason: terminalError.stopReason,
      } as AppEvent)
    }
    const phase = terminalError
      ? terminalError.kind === 'aborted'
        ? 'cancelled'
        : 'failed'
      : 'idle'
    deps.emit({ ...base, type: 'run', phase, settled: true, ...(phase === 'idle' && goalProgress ? { goalProgress } : {}) } as AppEvent)
    if (queueBusy) return
    const outcome = phase === 'idle' ? 'success' : phase === 'cancelled' ? 'cancelled' : 'failed'
    deps.emit({
      ...base,
      type: 'completion',
      outcome,
      settled: true,
      promptPreview,
      responsePreview,
      durationMs,
    } as CompletionEvent)
  })
}

function availableLevelsOf(session: unknown): string[] | undefined {
  try {
    const levels = (session as { getAvailableThinkingLevels?: () => unknown[] } | null)?.getAvailableThinkingLevels?.()
    return Array.isArray(levels) && levels.length > 0 ? levels.map(String) : undefined
  } catch {
    return undefined
  }
}

export function handleSessionEvent(event: AgentSessionEvent, deps: SessionEventDeps): void {
  const base = deps.baseEvent()
  const session = deps.getSession()
  const uiBridge = deps.getUiBridge()

  switch (event.type) {
    case 'agent_start': {
      const hadProvisionalRun = deps.isAgentTurnActive()
      deps.setAgentTurnActive(true)
      deps.setPromptPreflightActive(false)
      if (!hadProvisionalRun) {
        deps.setCurrentRunId(`run-${randomUUID()}`)
        deps.setCurrentTurnId(`turn-${deps.nextSeq()}`)
      }
      resetSessionEventTracking()
      lastAssistantPreview = ''
      runStartedAt = Date.now()
      const activeModel = deps.getSessionModelKey()
      const activeThinking = session?.thinkingLevel
      const availThinking = availableLevelsOf(session)
      deps.emit({
        ...deps.baseEvent(),
        type: 'run',
        phase: 'running',
        ...(activeModel ? { model: activeModel } : {}),
        ...(activeThinking ? { thinkingLevel: activeThinking } : {}),
        ...(availThinking ? { availableThinkingLevels: availThinking } : {}),
      } as AppEvent)
      break
    }
    case 'agent_end': {
      const willRetry = event.willRetry
      const lastAssistant = lastAssistantFromMessages(event.messages || [])
      if (willRetry) {
        pendingTerminalError = null
        break
      }
      pendingTerminalError = terminalErrorFromAssistant(lastAssistant)
      break
    }
    case 'agent_settled': {
      emitSettledRun(deps)
      break
    }
    case 'turn_start': {
      deps.setCurrentTurnId(`turn-${deps.nextSeq()}`)
      break
    }
    case 'turn_end': {
      const msg = event.message as PiSessionMessage
      const totals = piUsageTotals(msg?.usage)
      if (totals) {
        deps.emit({ ...base, type: 'run', phase: 'running', usage: totals } as AppEvent)
      }
      break
    }
    case 'message_start': {
      const msg = event.message as PiSessionMessage
      if (msg?.role === 'assistant') {
        assistantTextSnapshot = ''
        assistantThinkingSnapshot = ''
        deps.emit({ ...base, type: 'message', role: 'assistant', phase: 'start' } as AppEvent)
      } else if (msg?.role === 'user') {
        deps.emit({
          ...base,
          type: 'message',
          role: 'user',
          phase: 'start',
          text: normalizeUserMessageDisplayText(extractTextFromPiMessage(msg)),
        } as AppEvent)
        lastUserPreview = normalizeUserMessageDisplayText(extractTextFromPiMessage(msg))
      }
      break
    }
    case 'message_update': {
      const msg = event.message as PiSessionMessage
      const ame = event.assistantMessageEvent as
        | { type?: string; delta?: string; content?: string; text?: string }
        | undefined
      const stream = assistantStreamDeltaFromMessageUpdate(msg, ame)
      if (stream.text && stream.textSource) {
        const nextText = takeStreamUpdate(assistantTextSnapshot, stream.text, stream.textSource)
        assistantTextSnapshot = nextText.cumulative
        if (nextText.chunk) {
          deps.emit({
            ...base,
            type: 'message',
            role: 'assistant',
            phase: 'delta',
            text: nextText.chunk,
            contentKind: 'text',
          } as AppEvent)
        }
      }
      if (stream.thinking && stream.thinkingSource) {
        const nextThinking = takeStreamUpdate(
          assistantThinkingSnapshot,
          stream.thinking,
          stream.thinkingSource,
        )
        assistantThinkingSnapshot = nextThinking.cumulative
        if (nextThinking.chunk) {
          deps.emit({
            ...base,
            type: 'message',
            role: 'assistant',
            phase: 'delta',
            text: nextThinking.chunk,
            contentKind: 'thinking',
          } as AppEvent)
        }
      }
      break
    }
    case 'message_end': {
      const msg = event.message as PiSessionMessage
      if (msg?.role === 'assistant') {
        pendingTerminalError = terminalErrorFromAssistant(msg)
        lastAssistantPreview = extractTextFromPiMessage(msg)
      } else if (msg?.role === 'user') {
        lastUserPreview = normalizeUserMessageDisplayText(extractTextFromPiMessage(msg))
      }
      const text = msg?.role === 'assistant' ? extractTextFromPiMessage(msg) : undefined
      queueMicrotask(() => {
        const entryId = session?.sessionManager?.getLeafId?.() ?? undefined
        if (msg?.role === 'assistant') {
          deps.emit({
            ...base,
            type: 'message',
            role: 'assistant',
            phase: 'end',
            text,
            sessionEntryId: entryId,
          } as AppEvent)
        } else if (msg?.role === 'user') {
          deps.emit({
            ...base,
            type: 'message',
            role: 'user',
            phase: 'end',
            sessionEntryId: entryId,
          } as AppEvent)
        }
      })
      assistantTextSnapshot = ''
      assistantThinkingSnapshot = ''
      break
    }
    case 'tool_execution_start': {
      if ((event.toolName === 'edit' || event.toolName === 'write') && typeof base.workspaceId === 'string') {
        beginTurnFileSnapshot(event.toolCallId, base.workspaceId, event.args)
      }
      if (event.args) deps.captureAdapterTool?.(event.toolName, event.args)
      if (uiBridge && event.args) {
        const interact = resolveInteractByTool(event.toolName)
        if (interact && interact.schema !== 'questions') {
          const extracted: Record<string, unknown> = {}
          for (const [field, path] of Object.entries(interact.fields || {})) {
            extracted[field] = extractJsonPath(event.args, path)
          }
          uiBridge.setInteractArgs(interact.schema, extracted)
        }
      }
      deps.emit({
        ...base,
        type: 'tool',
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        phase: 'start',
        input: event.args,
      } as AppEvent)
      break
    }
    case 'tool_execution_update': {
      const statusLine = extractStatusFromOutput(event.partialResult)
      const partialResult = event.partialResult as { details?: unknown } | null | undefined
      const parentSessionFile = typeof base.sessionFile === 'string' ? base.sessionFile : undefined
      const details = enrichToolChildSessionFiles(
        event.toolName,
        parentSessionFile,
        partialResult?.details,
      )
      if (details !== undefined) deps.captureAdapterTool?.(event.toolName, details)
      if (statusLine || details !== undefined) {
        deps.emit({
          ...base,
          type: 'tool',
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          phase: 'update',
          output: statusLine ?? undefined,
          details,
        } as AppEvent)
      }
      break
    }
    case 'tool_execution_end': {
      const snapshot = finishTurnFileSnapshot(event.toolCallId, event.isError)
      if (snapshot && typeof base.runId === 'string' && base.runId) {
        sendToMain({ type: 'turn-file-snapshot', runId: base.runId, snapshot })
      }
      const endResult = event.result as { details?: unknown }
      const parentSessionFile = typeof base.sessionFile === 'string' ? base.sessionFile : undefined
      const details = enrichToolChildSessionFiles(
        event.toolName,
        parentSessionFile,
        endResult?.details,
      )
      deps.captureAdapterTool?.(event.toolName, details ?? endResult)
      deps.emit({
        ...base,
        type: 'tool',
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        phase: 'end',
        output: endResult,
        details,
        isError: event.isError,
      } as AppEvent)
      if (event.toolName === 'edit' || event.toolName === 'write') {
        const args = (event as { args?: { path?: string } }).args
        if (args?.path) {
          deps.emit({
            ...base,
            type: 'file',
            source: event.toolName,
            path: args.path,
            changeType: event.toolName === 'write' ? 'added' : 'modified',
          } as AppEvent)
        }
      } else if (event.toolName === 'codemode') {
        for (const call of parseCodemodeCalls(details)) {
          if (call.status !== 'ok') continue
          if (call.name !== 'edit' && call.name !== 'write') continue
          const filePath = extractCodemodeArgField(call.args, 'path') ?? extractCodemodeArgField(call.args, 'file_path')
          if (filePath) {
            deps.emit({
              ...base,
              type: 'file',
              source: call.name,
              path: filePath,
              changeType: call.name === 'write' ? 'added' : 'modified',
            } as AppEvent)
          }
        }
      }
      break
    }
    case 'compaction_start': {
      // Record the window pi is holding right now. Compaction firing at 36% of the *real* window
      // means the runtime's model snapshot is stale (models.json edited outside pi.models.set,
      // which is the only path that reloads live workers) — without this number the case is
      // indistinguishable from a genuine upstream overflow.
      const usage = session?.getContextUsage?.()
      if (usage) {
        console.warn(
          `[compaction] start: tokens=${usage.tokens ?? 'unknown'} window=${usage.contextWindow} percent=${usage.percent ?? 'unknown'}`,
        )
      }
      deps.emit({
        ...base,
        type: 'compaction',
        phase: 'start',
        ...(usage ? { contextWindow: usage.contextWindow, contextTokens: usage.tokens ?? undefined } : {}),
      } as AppEvent)
      sendToMain({ type: 'extension-ui-dismiss-all', reason: 'compaction' })
      break
    }
    case 'session_info_changed':
    case 'thinking_level_changed': {
      if (session) {
        deps.emit({
          ...base,
          type: 'run',
          phase: 'state',
          model: deps.getSessionModelKey(),
          thinkingLevel: session.thinkingLevel,
          availableThinkingLevels: availableLevelsOf(session),
        } as AppEvent)
      }
      break
    }
    case 'queue_update': {
      deps.emit({
        ...base,
        type: 'queue',
        steering: (event.steering || []).map(normalizeUserMessageDisplayText),
        followUp: (event.followUp || []).map(normalizeUserMessageDisplayText),
      } as AppEvent)
      queuedSteering = event.steering?.length ?? 0
      queuedFollowUp = event.followUp?.length ?? 0
      break
    }
    case 'auto_retry_start': {
      const e = event as { attempt?: number; maxAttempts?: number; delayMs?: number; errorMessage?: string }
      deps.emit({
        ...base,
        type: 'retry',
        phase: 'start',
        attempt: e.attempt,
        maxAttempts: e.maxAttempts,
        delayMs: e.delayMs,
        errorMessage: e.errorMessage,
      } as AppEvent)
      break
    }
    case 'auto_retry_end': {
      const e = event as { success?: boolean; finalError?: string; attempt?: number }
      deps.emit({ ...base, type: 'retry', phase: 'end', attempt: e.attempt } as AppEvent)
      if (!e.success && e.finalError) {
        pendingTerminalError = {
          text: e.attempt
            ? `Aborted after ${e.attempt} retry attempt\n${e.finalError}`
            : String(e.finalError),
          kind: 'retry',
          stopReason: 'error',
        }
      }
      break
    }
    case 'compaction_end': {
      const e = event as { errorMessage?: string; aborted?: boolean }
      if (e.errorMessage && !e.aborted) {
        deps.emit({
          ...base,
          type: 'agent_error',
          text: String(e.errorMessage),
          kind: 'error',
          stopReason: 'error',
        } as AppEvent)
      }
      {
        const cr = (event as { result?: PiCompactionEndResult }).result
        deps.emit({
          ...base,
          type: 'compaction',
          phase: 'end',
          tokensSaved: cr?.tokensBefore,
          summary: cr?.summary,
        } as AppEvent)
      }
      break
    }
  }
}
