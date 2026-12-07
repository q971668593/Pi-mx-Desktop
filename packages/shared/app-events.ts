// AppEvent - Unified event model for Renderer/Main/Worker

import type { CompletionOutcome } from './completion-preview'
import type { AdapterWidgetProjection, AdapterWidgetProtocol } from './adapter-widget'

export interface AppEventBase {
  seq: number
  workspaceId: string
  sessionId?: string
  /** pi session JSONL path — stable routing key across UI / Worker */
  sessionFile?: string
  runId?: string
  turnId?: string
  timestamp: number
}

export interface MessageEvent extends AppEventBase {
  type: 'message'
  role: 'user' | 'assistant' | 'system'
  phase: 'start' | 'delta' | 'end'
  text?: string
  /** assistant 流：正文 vs 思维链 */
  contentKind?: 'text' | 'thinking'
  /** pi JSONL entry id（跳转 /tree 用） */
  sessionEntryId?: string
}

export interface ToolEvent extends AppEventBase {
  type: 'tool'
  toolCallId: string
  toolName: string
  phase: 'start' | 'update' | 'end'
  input?: unknown
  output?: unknown
  details?: unknown
  isError?: boolean
}

export interface FileEvent extends AppEventBase {
  type: 'file'
  source: 'edit' | 'write' | 'bash-diff' | 'git'
  path: string
  changeType: 'added' | 'modified' | 'deleted' | 'renamed'
}

export interface RunEvent extends AppEventBase {
  type: 'run'
  phase: 'started' | 'running' | 'idle' | 'failed' | 'cancelled' | 'state'
  model?: string
  thinkingLevel?: string
  /** Thinking levels the session's current model supports (pi `getAvailableThinkingLevels`). */
  availableThinkingLevels?: string[]
  /** Internal lifecycle marker: emitted only from SDK agent_settled. */
  settled?: boolean
  goalProgress?: number[]
  /**
   * SDK could not restore the session's saved model (missing registry entry / auth)
   * and fell back to another model. Surface in UI — do not leave as worker-only log.
   */
  modelFallbackMessage?: string
  /** This run was triggered by crash recovery, not the user. */
  recovery?: boolean
  usage?: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    cost: number
  }
  toolStats?: {
    total: number
    running: number
    failed: number
  }
}

export interface CompactionEvent extends AppEventBase {
  type: 'compaction'
  phase: 'start' | 'end'
  tokensBefore?: number
  tokensSaved?: number
  /** Window pi was actually using at compaction time. A stale model snapshot shows up here as a
   *  smaller window than the model really has — that is why a session compacts long before the
   *  real limit, and why the model then keeps saying it is nearly out of context. */
  contextWindow?: number
  /** Estimated context tokens at compaction time (the number compared against the window). */
  contextTokens?: number
  summary?: string
}

/** pi auto-retry of a failed model request (timeout, 5xx…): start of each wait, then end. */
export interface RetryEvent extends AppEventBase {
  type: 'retry'
  phase: 'start' | 'end'
  attempt?: number
  maxAttempts?: number
  delayMs?: number
  errorMessage?: string
}

// B-layer slash command dispatch (R0-1): observable slash execution
export interface SlashEvent extends AppEventBase {
  type: 'slash'
  command: string
  status: 'dispatched' | 'ok' | 'error' | 'info'
  text?: string
}

/** pi AgentSession queue_update：运行中已入队的 steer / follow-up（对齐 TUI 输入框上方淡色展示） */
export interface QueueEvent extends AppEventBase {
  type: 'queue'
  steering: string[]
  followUp: string[]
}

/** Agent 轮次失败 / 中止 / 重试耗尽（时间线 error 卡片） */
export interface AgentErrorEvent extends AppEventBase {
  type: 'agent_error'
  text: string
  kind?: 'error' | 'aborted' | 'retry'
  stopReason?: string
}

/** Worker-owned completion fact. Main is the only delivery-policy owner. */
export interface CompletionEvent extends AppEventBase {
  type: 'completion'
  outcome: CompletionOutcome
  settled: true
  promptPreview?: string
  responsePreview?: string
  durationMs?: number
}

export interface ExtensionWidgetEvent extends AppEventBase {
  type: 'extension_widget'
  phase: 'set' | 'clear'
  widgetKey: string
  adapterId: string
  protocol: AdapterWidgetProtocol
  state?: AdapterWidgetProjection
}

// SDK 安装进度（设置页 UI 用，与会话无关，不继承 AppEventBase）
export interface SdkInstallProgressEvent {
  type: 'sdk-install-progress'
  version: string
  line?: string
  done?: boolean
  error?: string
}

/** Active SDK changed after a successful install/switch; invalidate SDK-owned projections. */
export interface SdkRuntimeChangedEvent {
  type: 'sdk-runtime-changed'
}

/** One question the provider's login flow is waiting on. */
export interface ModelAuthPrompt {
  kind: 'text' | 'secret' | 'select' | 'manual_code'
  message: string
  placeholder?: string
  options?: { id: string; label: string; description?: string }[]
}

/** What the login flow wants the user to see (URL to open, device code, progress). */
export type ModelAuthNotice =
  | { kind: 'info'; message: string; links?: { url: string; label?: string }[] }
  | { kind: 'auth_url'; url: string; instructions?: string }
  | {
      kind: 'device_code'
      userCode: string
      verificationUri: string
      intervalSeconds?: number
      expiresInSeconds?: number
    }
  | { kind: 'progress'; message: string }

/**
 * Interactive subscription (OAuth) login for an SDK provider, streamed to the renderer.
 *
 * The flow lives in the main process so the token lands in auth.json via the SDK's own
 * credential store; the renderer only renders notices and answers prompts.
 */
export interface ModelAuthEvent {
  type: 'model-auth'
  providerId: string
  phase: 'prompt' | 'notice' | 'done' | 'error' | 'cancelled'
  /** Set for `prompt`: echo it back with `ipc:model.auth.answer`. */
  promptId?: string
  prompt?: ModelAuthPrompt
  notice?: ModelAuthNotice
  error?: string
}

export interface AdapterCatalogChangedEvent {
  type: 'adapter-catalog-changed'
  workspaceId?: string
  revision?: string
}

/** A remote (phone) client changed a setting the renderer caches; reload it. */
export interface RemoteSettingsChangedEvent {
  type: 'remote-settings-changed'
  /** `projects`: the phone added / hid a project — the sidebar re-lists. */
  key: 'capabilities' | 'cacheWarming' | 'sessions' | 'rewound' | 'projects'
  sessionFile?: string
  /** For `sessions`: the workspace whose session list changed. */
  workspaceId?: string
}

/**
 * A model the user picked for a session while it had no worker could not be applied when the
 * worker actually bound (registry lookup failed, auth missing/expired, provider unreachable).
 * The pick is kept for a later retry but is no longer shown as the truth — the session falls
 * back to its previous/default model, which is what the UI now displays. Emitted once per
 * pick (the first failed apply), not on every automatic retry.
 */
export interface SessionModelApplyFailedEvent {
  type: 'session-model-apply-failed'
  sessionFile: string
  workspaceId?: string
  provider: string
  modelId: string
  thinkingLevel?: string
  error: string
  timestamp: number
}

/**
 * Crash recovery lifecycle, emitted by the worker executing the self-heal.
 * `resumed` = the recovery turn was successfully triggered; `finished` = the whole
 * recovery attempt concluded (recovered=true means the turn actually ran to completion).
 */
export interface RecoveryEvent extends AppEventBase {
  type: 'recovery'
  phase: 'resumed' | 'finished'
  recovered: boolean
  /** Tail shape the healer diagnosed before acting. */
  tailState?: 'awaiting-user-reply' | 'dangling-tool-calls' | 'settled' | 'empty'
  injectedToolResults?: number
  text?: string
}

export type AppEvent =
  | MessageEvent
  | ToolEvent
  | FileEvent
  | RunEvent
  | CompactionEvent
  | RetryEvent
  | SlashEvent
  | QueueEvent
  | AgentErrorEvent
  | CompletionEvent
  | ExtensionWidgetEvent
  | SdkInstallProgressEvent
  | SdkRuntimeChangedEvent
  | ModelAuthEvent
  | AdapterCatalogChangedEvent
  | RemoteSettingsChangedEvent
  | SessionModelApplyFailedEvent
  | RecoveryEvent

export const APP_EVENT_CHANNEL = 'app:event'
