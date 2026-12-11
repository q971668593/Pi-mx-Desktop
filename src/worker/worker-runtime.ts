import { refreshAgentContext } from './session-context-refresh.js'
import { randomUUID } from 'node:crypto'
import type {
  AgentSession,
  AgentSessionEvent,
  AgentSessionRuntime,
  CreateAgentSessionRuntimeFactory,
  EventBus,
  ExtensionFactory,
  InlineExtension,
  ModelRuntime,
} from '@earendil-works/pi-coding-agent'
import type { AppEvent } from '@shared/app-events'
import { formatSessionModelKey, type SessionModelRef } from '@shared/worker-model'
import { createDesktopUIBridge, type DesktopUIBridge } from './desktop-ui-bridge.js'
import { createDesktopWidgetHost } from './desktop-widget-host.js'
import { applySkillsOverride } from './skill-override.js'
import { decorateQuestionnaireTools } from './questionnaire-tool-decorator.js'
import { guardExtensionCapabilityTools } from './extension-capability-guard.js'
import {
  handleSessionEvent as dispatchSessionEvent,
  resetCompletionTurnTracking,
  resetSessionEventTracking,
} from './worker-session-events.js'
import { errorMessage } from '@shared/error-message'
import { sendToMain } from './worker-transport.js'
import { translateEventPaths } from './worker-path-bridge.js'
import { prepareAdapterCatalog, installAdapterCatalog } from '../extension-compat/adapter-loader.js'
import { capabilitiesExtension, resetCapabilities } from './worker-capabilities.js'
import { goalExtension, setGoalSection } from './worker-goal.js'
import { lessonsExtension } from './worker-lessons.js'
import { runtimeBudgetExtension } from './worker-budget.js'
import { leakedToolCallRecoveryExtension } from './worker-leaked-tool-recovery.js'
import { modelRoutersExtension } from './worker-model-routers.js'
import { usageMetricsExtension } from './worker-usage-metrics.js'
import { browserToolsExtension } from './worker-browser-tools.js'
// canvas_* 主机工具注册（上游移植的隐藏 inline 扩展）
import { canvasToolsExtension } from './worker-canvas-tools.js'
import { webSearchToolsExtension } from './worker-web-search-tools.js'
import { terminalToolsExtension } from './worker-terminal-tools.js'
import { teamToolsExtension } from './worker-team-tools.js'
import { imageToolsExtension } from './worker-image-tools.js'
import { askToolsExtension } from './worker-ask-tools.js'
import { knowledgeToolsExtension } from './worker-knowledge-tools.js'



export type WorkerModelRuntime = Pick<
  ModelRuntime,
  'getModel' | 'getModels' | 'getAvailable' | 'getAvailableSnapshot' | 'hasConfiguredAuth' | 'refresh' | 'getProviderAuthStatus' | 'listCredentials' | 'streamSimple'
>

export type WorkerMutableState = {
  sdk: typeof import('@earendil-works/pi-coding-agent') | null
  activeSdkPath: string | null
  /** 随安装包携带的扩展（billion-context）——只在这个 worker 的会话里加载。 */
  builtinExtensionPaths: string[]
  sharedEventBus: EventBus | null
  /** Canonical model/auth runtime owned by the current AgentSessionRuntime services. */
  modelRuntime: WorkerModelRuntime | null
  /** Live AgentSession (always mirrors runtime.session when runtime is set). */
  session: AgentSession | null
  /** Owns session replacement: new / switch / fork / clone. */
  runtime: AgentSessionRuntime | null
  uiBridge: DesktopUIBridge | null
  widgetHost: ReturnType<typeof createDesktopWidgetHost> | null
  pendingAdapterCatalog: import('../extension-compat/adapter-schema').AdapterCatalog | null
  seq: number
  currentCwd: string
  currentSessionId: string
  currentRunId: string
  currentTurnId: string
  unsubscribe: (() => void) | null
  agentTurnActive: boolean
  promptPreflightActive: boolean
  /** Stop arrived while prompt() was still in preflight — there was no agent run to abort yet. */
  abortAfterPreflight: boolean
  promptSent: boolean
}

export const st: WorkerMutableState = {
  sdk: null,
  activeSdkPath: null,
  builtinExtensionPaths: [],
  sharedEventBus: null,
  modelRuntime: null,
  session: null,
  runtime: null,
  uiBridge: null,
  widgetHost: null,
  pendingAdapterCatalog: null,
  seq: 0,
  currentCwd: '',
  currentSessionId: '',
  currentRunId: '',
  currentTurnId: '',
  unsubscribe: null,
  agentTurnActive: false,
  promptPreflightActive: false,
  abortAfterPreflight: false,
  promptSent: false,
}

function nextSeq(): number {
  return ++st.seq
}

export function beginRunIdentity(): void {
  st.currentRunId = `run-${randomUUID()}`
  st.currentTurnId = `turn-${nextSeq()}`
}

export function emit(event: AppEvent): void {
  sendToMain({ type: 'app-event', event: translateEventPaths(event) })
}

function now(): number {
  return Date.now()
}

export function currentSessionModelKey(): string | undefined {
  return st.session ? formatSessionModelKey(st.session.model as SessionModelRef) : undefined
}

export function baseEvent() {
  return {
    seq: nextSeq(),
    workspaceId: st.currentCwd,
    sessionId: st.currentSessionId,
    sessionFile: st.session?.sessionFile,
    runId: st.currentRunId,
    turnId: st.currentTurnId,
    timestamp: now(),
  }
}

export function isSessionBusy(): boolean {
  return !!(st.agentTurnActive || st.session?.isStreaming)
}

function detachSessionSubscription(): void {
  if (st.unsubscribe) {
    st.unsubscribe()
    st.unsubscribe = null
  }
}

/** After Runtime replaces the AgentSession: resubscribe + rebind desktop extensions. */
export async function rebindAfterRuntimeReplace(session: AgentSession): Promise<void> {
  // A worker can switch sessions: the pinned goal belongs to the session it came from.
  // Main re-sends it before the next prompt.
  setGoalSection(null)
  detachSessionSubscription()
  resetSessionEventTracking()
  resetCompletionTurnTracking()
  st.widgetHost?.dispose()
  st.widgetHost = null
  st.session = session
  st.modelRuntime = st.runtime?.services.modelRuntime ?? session.modelRuntime ?? null
  st.currentSessionId = session.sessionId
  st.currentRunId = ''
  st.currentTurnId = ''
  st.agentTurnActive = false
  st.promptPreflightActive = false
  st.abortAfterPreflight = false
  try {
    const cwd = session.sessionManager?.getCwd?.()
    if (typeof cwd === 'string' && cwd.length > 0) st.currentCwd = cwd
  } catch {
    /* ignore */
  }
  await prepareAdapterCatalog(st.currentCwd, { refresh: true })
  await bindDesktopExtensions(session)
  st.unsubscribe = session.subscribe((event: AgentSessionEvent) => {
    handleSessionEvent(event)
  })
  emitSessionModelState()
}

/** Thinking levels the current model supports (empty when the SDK cannot tell). */
export function availableThinkingLevels(): string[] | undefined {
  try {
    const levels = st.session?.getAvailableThinkingLevels?.()
    return Array.isArray(levels) && levels.length > 0 ? levels.map(String) : undefined
  } catch {
    return undefined
  }
}

/** Push current session model to renderer; optionally include SDK model restore fallback. */
export function emitSessionModelState(opts?: { modelFallbackMessage?: string | null }): void {
  if (!st.session) return
  const modelStr = currentSessionModelKey()
  const fallback = String(opts?.modelFallbackMessage || '').trim()
  emit({
    ...baseEvent(),
    type: 'run',
    phase: 'state',
    model: modelStr,
    thinkingLevel: st.session.thinkingLevel,
    availableThinkingLevels: availableThinkingLevels(),
    ...(fallback ? { modelFallbackMessage: fallback } : {}),
  })
}

function noteModelFallbackFromRuntime(): void {
  const fallback = String(st.runtime?.modelFallbackMessage || '').trim()
  if (!fallback) return
  console.warn('[Worker] Model fallback:', fallback)
  emitSessionModelState({ modelFallbackMessage: fallback })
}

/**
 * The CLI loads codemode, tool_search and MCP as built-in extensions; SDK sessions only get them
 * when the host adds them. They read `defaultTools`, `codemode.*` and `mcp.json` themselves, so the
 * settings pages drive them. Older SDKs without the factories simply run without them.
 */
function piBuiltinExtensions(sdk: unknown): InlineExtension[] {
  const s = sdk as Record<string, (() => ExtensionFactory) | undefined>
  const out: InlineExtension[] = []
  for (const [name, key] of [
    ['codemode', 'createCodemodeExtension'],
    ['tool-search', 'createToolSearchExtension'],
    ['mcp', 'createMcpExtension'],
  ] as const) {
    const create = s[key]
    if (typeof create !== 'function') continue
    try {
      // replaceable: an installed extension that registers the same tool/command (e.g. pi-mcp-adapter
      // registering /mcp) replaces it, exactly like the CLI's built-ins.
      out.push({ name, builtin: true, replaceable: true, hidden: true, factory: create() } as InlineExtension)
    } catch (e) {
      console.warn(`[Worker] ${key} failed:`, errorMessage(e))
    }
  }
  return out
}

const modelSelectSyncExtension: InlineExtension = {
  name: 'pi-desktop-model-select-sync',
  hidden: true,
  factory: (pi) => {
    pi.on('model_select', () => {
      emitSessionModelState()
    })
  },
}

function buildRuntimeFactory(): CreateAgentSessionRuntimeFactory {
  const sdk = st.sdk!
  return async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
    await prepareAdapterCatalog(cwd, { refresh: true })
    const services = await sdk.createAgentSessionServices({
      cwd,
      agentDir,
      resourceLoaderOptions: {
        eventBus: st.sharedEventBus!,
        ...(st.builtinExtensionPaths.length > 0 ? { additionalExtensionPaths: [...st.builtinExtensionPaths] } : {}),
        extensionFactories: [...piBuiltinExtensions(sdk), modelSelectSyncExtension, capabilitiesExtension, goalExtension, lessonsExtension, runtimeBudgetExtension, leakedToolCallRecoveryExtension, browserToolsExtension, canvasToolsExtension, webSearchToolsExtension, terminalToolsExtension, teamToolsExtension, imageToolsExtension, askToolsExtension, knowledgeToolsExtension, modelRoutersExtension(agentDir), usageMetricsExtension],
        extensionsOverride: (result) => guardExtensionCapabilityTools(decorateQuestionnaireTools(result, cwd)),
        skillsOverride: applySkillsOverride as never,
      },
    })
    const created = await sdk.createAgentSessionFromServices({
      services,
      sessionManager,
      sessionStartEvent,
    })
    return {
      ...created,
      services,
      diagnostics: services.diagnostics ?? [],
    }
  }
}

function wireRuntimeCallbacks(runtime: AgentSessionRuntime): void {
  runtime.setBeforeSessionInvalidate(() => {
    detachSessionSubscription()
    st.session = null
    st.modelRuntime = null
    st.agentTurnActive = false
    st.promptPreflightActive = false
    st.abortAfterPreflight = false
  })
  runtime.setRebindSession(async (session) => {
    await rebindAfterRuntimeReplace(session)
  })
}

async function disposeRuntimeOrSession(): Promise<void> {
  detachSessionSubscription()
  st.agentTurnActive = false
  st.promptPreflightActive = false
  st.abortAfterPreflight = false
  if (st.runtime) {
    try {
      st.runtime.setRebindSession(undefined)
      st.runtime.setBeforeSessionInvalidate(undefined)
      await st.runtime.dispose()
    } catch (e) {
      console.warn('[Worker] runtime.dispose failed:', errorMessage(e))
      try {
        st.session?.dispose()
      } catch {
        /* ignore */
      }
    }
    st.runtime = null
    st.modelRuntime = null
    st.session = null
    return
  }
  if (st.session) {
    try {
      st.session.dispose()
    } catch {
      /* ignore */
    }
    st.session = null
  }
  st.modelRuntime = null
}

export function applyPendingAdapterCatalog(): void {
  if (!st.pendingAdapterCatalog || isSessionBusy()) return
  installAdapterCatalog(st.currentCwd, st.pendingAdapterCatalog)
  st.pendingAdapterCatalog = null
}

export async function initSession(cwd: string): Promise<void> {
  st.promptSent = false
  await disposeRuntimeOrSession()

  st.currentCwd = cwd
  const sdk = st.sdk!
  const agentDir = sdk.getAgentDir()
  const createRuntime = buildRuntimeFactory()
  const runtime = await sdk.createAgentSessionRuntime(createRuntime, {
    cwd,
    agentDir,
    sessionManager: sdk.SessionManager.create(cwd),
  })
  st.runtime = runtime
  wireRuntimeCallbacks(runtime)
  await rebindAfterRuntimeReplace(runtime.session)
  noteModelFallbackFromRuntime()
}

/**
 * Switch live runtime to an existing session file (or apply leaf tip if already bound).
 */
export async function switchOrLoadSession(
  sessionFile: string,
  leafOverride?: string | null,
): Promise<void> {
  const sdk = st.sdk!
  if (!st.runtime || !st.promptSent) {
    // Initial binding opens the file directly; the blank startup session has no switch to guard.
    await disposeRuntimeOrSession()
    const agentDir = sdk.getAgentDir()
    const sm = sdk.SessionManager.open(sessionFile)
    if (leafOverride === null) sm.resetLeaf?.()
    else if (typeof leafOverride === 'string' && leafOverride.length > 0) {
      try {
        sm.branch(leafOverride)
      } catch (e) {
        console.warn('[Worker] loadSession branch override failed:', e)
      }
    }
    const createRuntime = buildRuntimeFactory()
    const runtime = await sdk.createAgentSessionRuntime(createRuntime, {
      cwd: sm.getCwd?.() || st.currentCwd || process.cwd(),
      agentDir,
      sessionManager: sm,
    })
    st.runtime = runtime
    wireRuntimeCallbacks(runtime)
    await rebindAfterRuntimeReplace(runtime.session)
    noteModelFallbackFromRuntime()
    // Switches belong to the session, not this process: the previous one's must not leak in.
    resetCapabilities()
    return
  }

  const result = await st.runtime.switchSession(sessionFile)
  if (result.cancelled) {
    throw new Error('SESSION_SWITCH_CANCELLED')
  }
  resetCapabilities()
  // rebindSession already ran; apply leaf tip if requested
  if (leafOverride !== undefined && st.session) {
    try {
      const sm = st.session.sessionManager
      if (leafOverride === null) sm.resetLeaf?.()
      else if (leafOverride.length > 0) sm.branch(leafOverride)
      const ctx = sm.buildSessionContext?.()
      if (ctx?.messages) refreshAgentContext(st.session as never, ctx.messages)
    } catch (e) {
      console.warn('[Worker] leaf override after switchSession failed:', e)
    }
  }
  noteModelFallbackFromRuntime()
}

export async function runtimeNewSession(): Promise<{ cancelled: boolean }> {
  if (!st.runtime) {
    await initSession(st.currentCwd || process.cwd())
    resetCapabilities()
    return { cancelled: false }
  }
  const result = await st.runtime.newSession()
  if (!result.cancelled) resetCapabilities()
  return { cancelled: result.cancelled }
}

/**
 * TUI /fork: position defaults to "before" (user message text → selectedText).
 * TUI /clone: fork(leafId, { position: "at" }) with empty editor.
 */
export async function runtimeFork(
  entryId: string,
  options?: { position?: 'before' | 'at' },
): Promise<{ cancelled: boolean; selectedText?: string }> {
  if (!st.runtime) throw new Error('No runtime')
  const result = await st.runtime.fork(entryId, { position: options?.position ?? 'before' })
  resetCapabilities()
  return result
}

function buildCommandContextActions(sess: AgentSession) {
  return {
    waitForIdle: () => sess.waitForIdle(),
    // Extension session replacement deferred (PRD: extension parity out of scope).
    newSession: async () => ({ cancelled: true }),
    fork: async () => ({ cancelled: true }),
    navigateTree: async (
      targetId: string,
      options?: {
        summarize?: boolean
        customInstructions?: string
        replaceInstructions?: boolean
        label?: string
      },
    ) => {
      const result = await sess.navigateTree(targetId, {
        summarize: options?.summarize ?? false,
        customInstructions: options?.customInstructions,
        replaceInstructions: options?.replaceInstructions,
        label: options?.label,
      })
      return { cancelled: result.cancelled }
    },
    switchSession: async () => ({ cancelled: true }),
    reload: async () => {
      await prepareAdapterCatalog(st.currentCwd, { refresh: true })
      await sess.reload()
    },
  }
}

function workerTraceOn(): boolean {
  return (
    process.env.PI_AUDIO_TRACE === '1' ||
    process.env.PI_AUDIO_TRACE === 'true' ||
    process.env.PI_ALERT_TRACE === '1'
  )
}

function traceWorkerUi(
  req: import('./desktop-ui-bridge.js').ExtensionUIRequest,
  forwarded: boolean,
): void {
  if (!workerTraceOn()) return
  const detail =
    req.method === 'notify'
      ? { method: 'notify', notifyType: req.notifyType, msg: String(req.message || '').slice(0, 100) }
      : { method: req.method, kind: (req as { kind?: string }).kind }
  console.log('[audio-trace] worker.postExtensionUi', {
    forwarded,
    agentTurnActive: st.agentTurnActive,
    ...detail,
  })
}

function postExtensionUiToDesktop(req: import('./desktop-ui-bridge.js').ExtensionUIRequest): void {
  if (req.method === 'notify') {
    if (!st.agentTurnActive) {
      if (req.notifyType === 'error') {
        traceWorkerUi(req, true)
        sendToMain({ type: 'extension-ui-request', request: req })
      } else {
        traceWorkerUi(req, false)
      }
      return
    }
  }
  traceWorkerUi(req, true)
  sendToMain({ type: 'extension-ui-request', request: req })
}

function postExtensionUiDismiss(id: string, reason: 'timeout' | 'abort'): void {
  sendToMain({ type: 'extension-ui-dismiss', id, reason })
}

export async function bindDesktopExtensions(sess: AgentSession): Promise<void> {
  if (!st.uiBridge) {
    st.uiBridge = createDesktopUIBridge(
      st.sharedEventBus!,
      postExtensionUiToDesktop,
      postExtensionUiDismiss,
    )
  }
  // The host must exist before binding: bindExtensions fires session_start, where extensions
  // register their widgets (often once, refreshing them later only via requestRender).
  st.widgetHost?.dispose()
  st.widgetHost = createDesktopWidgetHost({
    emit,
    baseEvent,
    projectDir: st.currentCwd,
    theme: (st.uiBridge.uiContext as { theme?: unknown }).theme ?? {},
  })
  st.uiBridge.attachWidgetHost(st.widgetHost)
  await sess.bindExtensions({
    uiContext: st.uiBridge.uiContext as never,
    mode: 'rpc',
    commandContextActions: buildCommandContextActions(sess),
  })
  try {
    const entries = sess.sessionManager?.getBranch?.() ?? sess.messages ?? []
    st.widgetHost.reconstructFromBranch(Array.isArray(entries) ? entries : [])
  } catch {
    /* history reconstruction is best-effort */
  }
}

function sessionEventDeps() {
  return {
    baseEvent,
    emit,
    getSession: () => st.session,
    getSessionModelKey: currentSessionModelKey,
    getUiBridge: () => st.uiBridge,
    captureAdapterTool: (toolName: string, payload: unknown) => st.widgetHost?.captureTool(toolName, payload),
    isAgentTurnActive: () => st.agentTurnActive,
    setAgentTurnActive: (v: boolean) => {
      st.agentTurnActive = v
    },
    setPromptPreflightActive: (value: boolean) => {
      st.promptPreflightActive = value
    },
    setCurrentRunId: (id: string) => {
      st.currentRunId = id
    },
    setCurrentTurnId: (id: string) => {
      st.currentTurnId = id
    },
    nextSeq,
  }
}

export function handleSessionEvent(event: AgentSessionEvent): void {
  if (event.type === 'agent_start' && st.abortAfterPreflight) {
    // The run the user already stopped has just begun: abort it now instead of letting it stream.
    st.abortAfterPreflight = false
    const session = st.session
    if (session) {
      queueMicrotask(() => {
        session.abort().catch((e: unknown) => console.error('[Worker] deferred abort failed:', e))
      })
    }
  }
  dispatchSessionEvent(event, sessionEventDeps())
  applyPendingAdapterCatalog()
}

export async function listSessions(cwd: string): Promise<unknown[]> {
  if (!st.sdk) return []
  try {
    return await st.sdk.SessionManager.list(cwd)
  } catch (e) {
    console.error('[Worker] listSessions failed:', e)
    return []
  }
}
