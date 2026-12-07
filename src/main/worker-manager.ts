// Worker Manager - multi-session utility process pool (sessionKey + workspace keys)

import { app, type BrowserWindow } from 'electron'
import type { AdapterCatalog } from '../extension-compat/adapter-schema'
import type { AppEvent } from '@shared/app-events'
import type {
  WorkerCommandInfo,
  WorkerCompletionItem,
  WorkerContextPreview,
  WorkerMessagesPage,
  WorkerModelRow,
  WorkerPromptTemplate,
  WorkerRequestPayload,
  WorkerResponsePayload,
  WorkerSessionOnDisk,
  WorkerSessionTreeNode,
  WorkerSkillInfo,
  WorkerState,
} from '@shared/worker-rpc-types'
import {
  attachWorkerHandlers,
  canAcquireNewWorker,
  disposeWorkerSlot,
  evictIdleWorkers,
  extensionUiDialogSource,
  forkWorkerForCwd,
  getBackgroundWorkerState,
  pruneIdleWorkersByTimeout,
  pruneIdleWorkersNow,
  remapSessionWorkerSlot,
  resetStuckAgentTurns,
  slotRequest,
} from './worker-manager-pool'
import type { GoalRoundStart, WorkerInitResult, WorkerSlot } from './worker-manager-types'
import { normalizeSessionKey, workspacePoolKey } from './worker-session-key'
import { getSessionGoalStore } from './session-goals-instance'
import { buildLessonRulesSection } from './feedback-lessons-store'
import { isWslWindowsPath, windowsPathToWsl, wslPathToWindows } from '@shared/wsl-path'
import { workspacePathsEqual } from '@shared/workspace-path'
import { getAgentRuntimeConfig, isWslRuntimeActive } from './wsl/runtime-config'
import { normalizeWorkspaceCwd } from './wsl/workspace-path'
import { readMaxSessionWorkers } from './worker-pool-config'
import { shouldForwardEventToRenderer } from './worker-event-filter'
import { configStore } from './config-store'
import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { createNewSessionInPool, nextWorkspacePoolKey } from './worker-manager-new-session'
import { readSessionMetaFromFile, sessionFilePathForFs } from './session-file-meta'
import {
  applySessionEventToSessionLeafOverride,
  clearSessionLeafOverride,
  getSessionLeafOverride,
  setSessionLeafOverride,
} from './session-leaf-override'
import { observeAppEventForCompletion, observeWorkerExitForCompletion } from './completion-notification-events'
import { observeAiActivityGlow } from './ai-activity-glow'
import { remoteTap } from './remote/tap'
import { getRunLedger } from './run-ledger-instance'
import { getSessionModelOverrides } from './session-model-overrides-instance'
import { applyPendingSessionModel } from './apply-pending-session-model'
import {
  clearRecoveryBudget,
  planCrashRecovery,
  quickTailUnfinished,
  readRecoveryBudget,
  writeRecoveryBudget,
  type RecoveryNotice,
} from './recovery-orchestrator'
import { decideRecovery, recordAttempt } from './recovery-policy'

interface InitResult extends WorkerInitResult {}

export class WorkerManager {
  private mainWindow: BrowserWindow | null = null
  /** Key: session abs path or `ws:${cwd}` */
  private pool = new Map<string, WorkerSlot>()
  private foregroundPoolKey: string | null = null
  private lifecycleChain: Promise<unknown> = Promise.resolve()

  /** 启动后只扫一次上次进程遗留的 run 记录。 */
  private orphanSwept = false

  /** 已记账「正在跑」的会话（转移表之外的去重器，进程内有效）。 */
  private readonly activeRuns = new Map<string, { slot: WorkerSlot; runId?: string }>()
  private readonly lastSuccessfulRun = new WeakMap<WorkerSlot, string>()

  /**
   * 等着「这一轮跑完再重载模型表」的槽位。
   *
   * models.json 可能被 agent 自己在 turn 中途改（本仓真实发生过）：立刻广播 reloadModels
   * 等于在对话进行到一半时换掉它正在用的模型注册表。改成先给空闲槽位重载，忙到 turn 结束再补。
   */
  private readonly pendingModelReload = new Set<string>()
  /**
   * 崩溃即时恢复进行中的会话。ensure 内的懒恢复钩子看到标记直接跳过——
   * 崩溃路径由 handleCrashRecovery 显式发 recoverTurn 并记账，懒钩子只负责
   * 用户手动重开/app 重启两种情况。没有这个互斥，一次崩溃会被记两次预算、弹两次提示。
   */
  private readonly recoveryInFlight = new Set<string>()
  private idleTimer: ReturnType<typeof setInterval> | null = null

  setMainWindow(win: BrowserWindow): void {
    this.mainWindow = win
    this.ensureIdleTimer()
  }

  private ensureIdleTimer(): void {
    if (this.idleTimer) return
    this.idleTimer = setInterval(() => {
      try {
        resetStuckAgentTurns(this.pool)
        pruneIdleWorkersByTimeout(this.pool, this.foregroundPoolKey, Date.now(), this.mainWindow)
      } catch {
        /* ignore */
      }
    }, 60_000)
    if (typeof this.idleTimer === 'object' && this.idleTimer && 'unref' in this.idleTimer) {
      ;(this.idleTimer as NodeJS.Timeout).unref?.()
    }
  }

  /** 手动一键清理所有非前台空闲会话进程，返回释放数量。 */
  pruneIdleWorkersNow(): number {
    return pruneIdleWorkersNow(this.pool, this.foregroundPoolKey, this.mainWindow)
  }

  async start(cwd: string): Promise<InitResult> {
    this.sweepOrphanedRunsOnce()
    const run = this.lifecycleChain.then(() => this.startWorkspaceUnlocked(cwd))
    this.lifecycleChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** Acquire or create a worker bound to sessionFile without changing UI foreground. */
  async ensureSessionWorker(sessionFile: string, cwd: string): Promise<InitResult> {
    const run = this.lifecycleChain.then(() => this.ensureSessionWorkerUnlocked(sessionFile, cwd))
    this.lifecycleChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** Bind a session worker and make it the UI foreground authority. */
  async focusSessionWorker(sessionFile: string, cwd: string): Promise<InitResult> {
    const run = this.lifecycleChain.then(async () => {
      const result = await this.ensureSessionWorkerUnlocked(sessionFile, cwd)
      const slot = this.pool.get(normalizeSessionKey(sessionFile))
      if (slot && !slot.stopping) this.setForeground(slot)
      return result
    })
    this.lifecycleChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private enqueueLifecycle<T>(task: () => Promise<T>): Promise<T> {
    const run = this.lifecycleChain.then(task)
    this.lifecycleChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private foregroundSlot(): WorkerSlot | null {
    if (!this.foregroundPoolKey) return null
    return this.pool.get(this.foregroundPoolKey) ?? null
  }

  private setForeground(slot: WorkerSlot): void {
    this.foregroundPoolKey = slot.poolKey
    slot.lastForegroundAt = Date.now()
  }

  private slotMatchesCurrentRuntime(slot: WorkerSlot): boolean {
    const runtime = getAgentRuntimeConfig()
    return slot.runtime.mode === runtime.mode && slot.runtime.distro === runtime.distro
  }

  /** Update view/extension UI authority without creating or binding a worker. */
  focusExistingSession(sessionFile: string): boolean {
    const sk = normalizeSessionKey(sessionFile)
    if (!sk) return false
    const slot = this.pool.get(sk)
    if (slot?.stopping) return false
    this.foregroundPoolKey = sk
    if (slot) slot.lastForegroundAt = Date.now()
    return slot != null
  }

  private async startWorkspaceUnlocked(cwd: string): Promise<InitResult> {
    const key = workspacePoolKey(cwd)
    const existing = this.pool.get(key)
    if (existing && !existing.stopping && this.slotMatchesCurrentRuntime(existing)) {
      this.setForeground(existing)
      evictIdleWorkers(this.pool, {
        foregroundKey: key,
        maxWorkers: readMaxSessionWorkers(),
        mainWindow: this.mainWindow,
      })
      if (existing.initPromise) return existing.initPromise
      const live = await this.requestOnSlot(existing, 'getState').catch(() => null)
      return {
        sessionId: String((live?.state as WorkerState)?.sessionId ?? ''),
        model: (live?.state as WorkerState)?.model as string | undefined,
        thinkingLevel: (live?.state as WorkerState)?.thinkingLevel as string | undefined,
      }
    }

    // Prefer reusing any session slot already on this cwd as workspace foreground
    for (const slot of this.pool.values()) {
      if (slot.cwd === cwd && !slot.stopping && this.slotMatchesCurrentRuntime(slot)) {
        this.setForeground(slot)
        return this.initResultFromSlot(slot)
      }
    }

    const maxWorkers = readMaxSessionWorkers()
    if (this.pool.size >= maxWorkers) {
      await evictIdleWorkers(this.pool, {
        foregroundKey: this.foregroundPoolKey,
        maxWorkers: maxWorkers - 1,
        mainWindow: this.mainWindow,
      })
    }
    const cap = canAcquireNewWorker(this.pool)
    if (!cap.ok) throw new Error(cap.reason)

    const { slot, init } = await forkWorkerForCwd(cwd, { poolKey: key, sessionFile: null })
    this.pool.set(key, slot)
    this.setForeground(slot)

    attachWorkerHandlers(slot, slot.worker, {
      mainWindow: this.mainWindow,
      getForegroundPoolKey: () => this.foregroundPoolKey,
      onAppEvent: (p) => this.forwardAppEvent(p),
      onSlotExit: (s, code) => this.handleSlotExit(s, code),
    })

    evictIdleWorkers(this.pool, {
      foregroundKey: key,
      maxWorkers: readMaxSessionWorkers(),
      mainWindow: this.mainWindow,
    })

    return init
  }

  /** Reuse an unbound workspace worker; workers already bound to another session stay isolated. */
  private findReusableSlotForSession(sessionFile: string, cwd: string): WorkerSlot | null {
    const sk = normalizeSessionKey(sessionFile)
    const wsKey = workspacePoolKey(cwd)
    const wsSlot = this.pool.get(wsKey)
    if (
      wsSlot &&
      !wsSlot.stopping &&
      !wsSlot.agentTurnActive &&
      !wsSlot.identityOpsInFlight &&
      this.slotMatchesCurrentRuntime(wsSlot) &&
      (!wsSlot.sessionFile || wsSlot.sessionFile === sk)
    ) {
      return wsSlot
    }
    return null
  }

  private async ensureSessionWorkerUnlocked(sessionFile: string, cwd: string): Promise<InitResult> {
    const sk = normalizeSessionKey(sessionFile)
    if (!sk) throw new Error('sessionFile required')

    const existing = this.pool.get(sk)
    if (existing && !existing.stopping && this.slotMatchesCurrentRuntime(existing)) {
      evictIdleWorkers(this.pool, {
        foregroundKey: this.foregroundPoolKey,
        maxWorkers: readMaxSessionWorkers(),
        mainWindow: this.mainWindow,
      })
      if (existing.initPromise) await existing.initPromise
      // Bind live session on worker; a failed/cancelled load must reach the caller.
      const leafId = getSessionLeafOverride(sk)
      await this.requestOnSlot(existing, 'loadSession', { sessionFile: sk, ...(leafId !== undefined ? { leafId } : {}) })
      existing.sessionFile = sk
      await this.applyPendingSessionModel(existing, sk)
      this.lazyResumeCrashedTurn(sk, existing)
      return this.initResultFromSlot(existing)
    }

    // A prewarmed workspace worker has no session to switch away from.
    const reusable = this.findReusableSlotForSession(sessionFile, cwd)
    if (reusable) {
      if (reusable.initPromise) await reusable.initPromise
      // Commit point: the worker may cancel or fail the switch and keep its old
      // session, so the pool identity only moves after loadSession succeeds.
      const leafId = getSessionLeafOverride(sk)
      await this.requestOnSlot(reusable, 'loadSession', { sessionFile: sk, ...(leafId !== undefined ? { leafId } : {}) })
      if (reusable.stopping) throw new Error('Worker stopped')
      const oldKey = reusable.poolKey
      const wasForeground = this.foregroundPoolKey === oldKey
      if (this.pool.get(oldKey) === reusable) this.pool.delete(oldKey)
      reusable.poolKey = sk
      reusable.sessionFile = sk
      this.pool.set(sk, reusable)
      if (wasForeground) this.foregroundPoolKey = sk
      await this.applyPendingSessionModel(reusable, sk)
      this.lazyResumeCrashedTurn(sk, reusable)
      return this.initResultFromSlot(reusable)
    }

    const maxWorkers = readMaxSessionWorkers()
    if (this.pool.size >= maxWorkers) {
      await evictIdleWorkers(this.pool, {
        foregroundKey: this.foregroundPoolKey,
        maxWorkers: maxWorkers - 1,
        mainWindow: this.mainWindow,
      })
    }
    const cap = canAcquireNewWorker(this.pool)
    if (!cap.ok) throw new Error(cap.reason)

    const { slot, init } = await forkWorkerForCwd(cwd, { poolKey: sk, sessionFile: sk })
    this.pool.set(sk, slot)

    attachWorkerHandlers(slot, slot.worker, {
      mainWindow: this.mainWindow,
      getForegroundPoolKey: () => this.foregroundPoolKey,
      onAppEvent: (p) => this.forwardAppEvent(p),
      onSlotExit: (s, code) => this.handleSlotExit(s, code),
    })

    try {
      await init
      await this.requestOnSlot(slot, 'loadSession', { sessionFile: sk })
    } catch (error) {
      if (this.pool.get(sk) === slot) this.pool.delete(sk)
      await disposeWorkerSlot(slot, this.mainWindow)
      throw error
    }

    // A model chosen while this session had no worker is applied now that it does, so the
    // session JSONL records the switch without having to boot a worker just to change a model.
    await this.applyPendingSessionModel(slot, sk)

    evictIdleWorkers(this.pool, {
      foregroundKey: this.foregroundPoolKey,
      maxWorkers: readMaxSessionWorkers(),
      mainWindow: this.mainWindow,
    })

    this.lazyResumeCrashedTurn(sk, slot)
    return this.initResultFromSlot(slot)
  }

  /**
   * Apply a model/thinking level the user picked while this session had no worker.
   * Runs after the session is bound, so the switch lands in the session JSONL through the
   * normal pi API — but selecting a model no longer has to boot a worker + parse a huge file.
   */
  private async applyPendingSessionModel(slot: WorkerSlot, sessionKey: string): Promise<void> {
    const overrides = getSessionModelOverrides()
    const before = overrides.get(sessionKey)
    const applied = await applyPendingSessionModel(
      (type, data) => this.requestOnSlot(slot, type, data),
      overrides,
      sessionKey,
    )
    if (!applied && before && !before.lastApplyFailedAt) {
      // First failure for this pick: tell the renderer once so the user sees why the session
      // fell back, instead of the pick silently vanishing from the composer.
      this.notifySessionModelApplyFailed(before, sessionKey)
    }
  }

  private notifySessionModelApplyFailed(
    pending: { provider: string; modelId: string; thinkingLevel?: string },
    sessionKey: string,
  ): void {
    try {
      if (!this.mainWindow || this.mainWindow.isDestroyed()) return
      this.mainWindow.webContents.send('ipc:events', {
        type: 'session-model-apply-failed',
        sessionFile: sessionKey,
        workspaceId: this.cwd || undefined,
        provider: pending.provider,
        modelId: pending.modelId,
        thinkingLevel: pending.thinkingLevel,
        error: 'worker rejected the pending model pick',
        timestamp: Date.now(),
      })
    } catch {
      /* notification is best effort */
    }
  }

  /** A session already bound to a live (not stopping) worker. */
  hasLiveSession(sessionFile: string): boolean {
    const key = normalizeSessionKey(sessionFile)
    const slot = key ? this.pool.get(key) : undefined
    return !!slot && !slot.stopping
  }

  private async initResultFromSlot(slot: WorkerSlot): Promise<InitResult> {
    if (slot.initPromise) {
      try {
        return await slot.initPromise
      } catch {
        /* fall through */
      }
    }
    const live = await this.requestOnSlot(slot, 'getState').catch(() => null)
    return {
      sessionId: String((live?.state as WorkerState)?.sessionId ?? ''),
      model: (live?.state as WorkerState)?.model as string | undefined,
      thinkingLevel: (live?.state as WorkerState)?.thinkingLevel as string | undefined,
    }
  }

  private forwardAppEvent(payload: {
    event: AppEvent
    fromCwd: string
    fromPoolKey: string
    sessionFile: string | null
    agentTurnActive: boolean
  }): void {
    const { event, fromCwd, fromPoolKey, sessionFile, agentTurnActive } = payload
    let enriched = event
    if (event && typeof event === 'object') {
      const base = { ...(event as object) } as Record<string, unknown>
      if ('workspaceId' in event) {
        base.workspaceId = (event as { workspaceId?: string }).workspaceId || fromCwd
      }
      if (sessionFile && !base.sessionFile) base.sessionFile = sessionFile
      enriched = base as unknown as AppEvent
    }
    applySessionEventToSessionLeafOverride(enriched)
    observeAppEventForCompletion(enriched)
    observeAiActivityGlow(enriched)
    remoteTap.appEvent(enriched)
    this.observeRunEvent(fromPoolKey, sessionFile, enriched)
    if (enriched.type === 'run' && (enriched.settled === true || enriched.phase === 'idle'
      || enriched.phase === 'failed' || enriched.phase === 'cancelled')) {
      this.applyDeferredModelReload(fromPoolKey)
    }
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    void agentTurnActive
    if (!shouldForwardEventToRenderer(enriched, { fromPoolKey, foregroundPoolKey: this.foregroundPoolKey })) return
    this.mainWindow.webContents.send('ipc:events', enriched)
  }

  /**
   * Run 账本：记录「哪个会话正在跑」。参考 opencode 的 write-ahead execution claim，
   * 只做诊断与崩溃归因，不改变 pi 的会话数据（不另造内核）。
   */
  private observeRunEvent(poolKey: string, sessionFile: string | null, event: AppEvent): void {
    if (event.type !== 'run') return
    const key = normalizeSessionKey(sessionFile || event.sessionFile || '')
    const slot = this.pool.get(poolKey)
    if (!key || !slot || slot.stopping) return
    const active = this.activeRuns.get(key)
    if (event.phase === 'started' || event.phase === 'running') {
      if (!active || active.slot !== slot || (active.runId && event.runId && active.runId !== event.runId)) {
        this.claimRun(key, slot, event.runId)
      } else if (!active.runId && event.runId) {
        active.runId = event.runId
        getRunLedger().identifyRun(key, event.runId)
      }
      return
    }
    if (event.phase !== 'idle' && event.phase !== 'failed' && event.phase !== 'cancelled') return
    if (!active || active.slot !== slot || (active.runId && event.runId && active.runId !== event.runId)) return
    this.activeRuns.delete(key)
    if (event.phase === 'idle' && event.settled && event.runId) {
      this.lastSuccessfulRun.set(slot, event.runId)
    }
    getRunLedger().releaseRun(key)
  }

  private claimRun(key: string, slot: WorkerSlot, runId?: string) {
    this.sweepOrphanedRunsOnce()
    this.lastSuccessfulRun.delete(slot)
    const active = { slot, runId }
    this.activeRuns.set(key, active)
    getRunLedger().beginRun({ sessionFile: key, cwd: slot.cwd, runId })
    return active
  }

  listInterruptedRuns() {
    this.sweepOrphanedRunsOnce()
    return getRunLedger().listOrphans()
  }

  /**
   * 一轮结束后补做被推迟的 models.json 重载，并再通知一次界面：
   * 推迟期间界面拿到的是旧表，重载完不复通知的话要等下次重启才看到新模型。
   */
  private applyDeferredModelReload(poolKey: string): void {
    if (!this.pendingModelReload.has(poolKey)) return
    const slot = this.pool.get(poolKey)
    if (!slot || slot.stopping || this.hasPendingTurn(slot)) return
    this.pendingModelReload.delete(poolKey)
    void this.requestOnSlot(slot, 'reloadModels')
      .then(() => {
        if (!this.mainWindow || this.mainWindow.isDestroyed()) return
        this.mainWindow.webContents.send('ipc:model-catalog-changed', {})
      })
      .catch((error) => console.warn('[WorkerManager] deferred model reload failed (ignored):', error))
  }

  private sweepOrphanedRunsOnce(): void {
    if (this.orphanSwept) return
    this.orphanSwept = true
    try {
      const { orphans } = getRunLedger().sweep('app-boot')
      if (orphans.length > 0) {
        console.warn(
          `[RunLedger] 上次退出时有 ${orphans.length} 个执行未收尾：`,
          orphans.map((row) => row.sessionFile),
        )
        // 审查报告 P6 修法：app 整体重启后的恢复路径。设计决策——不自动拉起 worker
        // （崩溃残留可能是用户已经不想继续的会话），但凡是「用户在等结果」的现场
        // 都通知渲染层；用户打开会话时懒恢复钩子会自动续跑，无需手动。
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
          for (const orphan of orphans) {
            if (!orphan.sessionFile || !quickTailUnfinished(orphan.sessionFile)) continue
            this.notifyRecovery({
              sessionFile: orphan.sessionFile,
              phase: 'respawn-idle',
              reason: 'boot-orphan-detected',
            })
          }
        }
      }
    } catch (error) {
      console.warn('[RunLedger] 启动清理失败（忽略）:', error)
    }
  }

  private orphanedRunCount(): number {
    try {
      return getRunLedger().listOrphans().length
    } catch {
      return 0
    }
  }

  private handleSlotExit(slot: WorkerSlot, code: number): void {
    const key = slot.poolKey
    // 槽位没了：挂在它名下的「推迟重载模型表」也一并作废
    this.pendingModelReload.delete(key)
    if (this.pool.get(key) === slot) this.pool.delete(key)
    if (this.foregroundPoolKey === key) this.foregroundPoolKey = null
    slot.initPromise = null
    if (slot.initRejecter) {
      slot.initRejecter(new Error(`Worker exited during init with code ${code}`))
      slot.initResolver = null
      slot.initRejecter = null
    }

    const sessionKey = normalizeSessionKey(slot.sessionFile || '')
    if (this.activeRuns.get(sessionKey)?.slot === slot) {
      this.activeRuns.delete(sessionKey)
      getRunLedger().markOrphaned(sessionKey, { reason: slot.stopping ? 'app-stop' : `worker-exit:${code}` })
    }

    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('ipc:worker-exit', {
        code,
        cwd: slot.cwd,
        sessionFile: slot.sessionFile,
        poolKey: key,
      })
    }
    if (code !== 0 && !slot.stopping) {
      observeWorkerExitForCompletion({ cwd: slot.cwd, sessionFile: slot.sessionFile })
    }

    if (slot.stopping || code === 0 || !slot.autoRestartEnabled) return

    // 崩溃自愈：替代旧的「auto-restart disabled」死路。只在绑定了会话的 slot 上尝试；
    // 恢复方案（要不要重启、退避多久、还是放弃）由 recovery-policy 决策层给出，
    // 预算持久化，确定性失败（auth/模型缺失/输入必 400）直接短路放弃给诊断。
    const sessionFile = slot.sessionFile
    if (!sessionFile) {
      this.notifyWorkerFatal(slot, code, 'detached-slot')
      return
    }
    void this.handleCrashRecovery(slot, sessionFile, code).catch((error) => {
      console.warn('[Recovery] 崩溃恢复编排自身异常（不影响主流程）:', error)
      this.notifyWorkerFatal(slot, code, 'orchestrator-error')
    })
  }

  private notifyWorkerFatal(slot: WorkerSlot, code: number, why: string): void {
    try {
      process.stderr.write(`[WorkerManager] Worker crashed; recovery not attempted (${why})\n`)
    } catch {
      /* ignore */
    }
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('ipc:worker-fatal', {
        code,
        cwd: slot.cwd,
        sessionFile: slot.sessionFile,
        orphanedRuns: this.orphanedRunCount(),
        message: 'Worker 已退出。请重新打开工作区；若界面空白请先结束任务管理器里多余的 pi Desktop 进程。',
      })
    }
  }

  private recoveryBudgetFilePath(): string {
    return join(app.getPath('userData'), 'recovery-budget.json')
  }

  private notifyRecovery(notice: RecoveryNotice): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('ipc:session-recovery', notice)
    }
  }

  /**
   * 崩溃即时恢复：决策 →（必要时退避）→ respawn → 显式 recoverTurn。
   * 记账点唯一：planCrashRecovery 在决策时记一次；懒恢复钩子在 recoveryInFlight
   * 置位期间直接跳过，所以一次崩溃只记一次预算、只弹一次提示。
   * 懒恢复钩子只负责用户手动重开/app 重启两种情况（那时本函数不在飞行中）。
   */
  private async handleCrashRecovery(slot: WorkerSlot, sessionFile: string, code: number): Promise<void> {
    const budgetFile = this.recoveryBudgetFilePath()
    const sk = normalizeSessionKey(sessionFile)
    const plan = planCrashRecovery(
      {
        sessionFile,
        cwd: slot.cwd,
        exitCode: code,
        stderrTail: slot.stderrTail,
      },
      budgetFile,
    )
    const { action } = plan
    if (action.action === 'none') return
    if (action.action === 'give-up') {
      this.notifyRecovery({ sessionFile, phase: 'giveup', reason: action.reason, diagnosis: action.diagnosis })
      return
    }
    this.recoveryInFlight.add(sk)
    try {
      this.notifyRecovery({ sessionFile, phase: 'started', reason: action.reason, delayMs: action.delayMs })
      if (action.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, action.delayMs))
      }
      try {
        await this.ensureSessionWorker(sessionFile, slot.cwd)
      } catch (error) {
        console.warn('[Recovery] respawn 失败:', error)
        this.notifyRecovery({
          sessionFile,
          phase: 'resume-failed',
          reason: 'respawn-failed',
          diagnosis: 'worker 重启失败——下次打开这个会话时会再次尝试恢复。',
        })
        return
      }
      this.notifyRecovery({ sessionFile, phase: 'respawned' })
      if (action.action === 'respawn-idle') {
        this.notifyRecovery({ sessionFile, phase: 'respawn-idle' })
        return
      }
      // respawn-and-resume：显式续跑（懒钩子此时被互斥跳过，不会双触发）
      const live = this.pool.get(sk)
      if (!live || live.stopping) {
        this.notifyRecovery({
          sessionFile,
          phase: 'resume-failed',
          reason: 'slot-gone',
          diagnosis: '自动续跑没有成功。对话记录完整保留——打开会话后手动发一条消息即可继续。',
        })
        return
      }
      type RecoverTurnResult = { willResume?: boolean; tailState?: string; error?: string } | null
      let result: RecoverTurnResult = null
      try {
        result = (await this.requestOnSlot(live, 'recoverTurn')) as unknown as RecoverTurnResult
      } catch (error) {
        console.warn('[Recovery] recoverTurn 请求失败:', error)
        this.notifyRecovery({
          sessionFile,
          phase: 'resume-failed',
          reason: 'request-failed',
          diagnosis: '自动续跑请求没有到达执行进程。对话记录完整保留，手动发一条消息即可继续。',
        })
        return
      }
      if (result?.willResume) {
        this.notifyRecovery({ sessionFile, phase: 'resume-triggered' })
      } else if (result?.tailState === 'settled' || result?.tailState === 'empty') {
        // 精确诊断推翻粗判：turn 其实已收尾——闭环孤儿记录，这次不打扰用户
        getRunLedger().releaseRun(sk)
      } else {
        this.notifyRecovery({
          sessionFile,
          phase: 'resume-failed',
          reason: result?.error ?? 'unknown',
          diagnosis: '自动续跑没有成功。对话记录完整保留——打开会话后手动发一条消息即可继续。',
        })
      }
    } finally {
      this.recoveryInFlight.delete(sk)
    }
  }

  /**
   * 懒恢复：会话 worker 绑定成功后的统一检查点（全系统唯一续跑入口）。
   * 触发条件全部满足才动手：账本里有该会话的孤儿记录（上次崩溃/异常退出残留）
   * + jsonl 尾部粗判未收尾 + 决策层放行（预算/确定性短路）。
   * 幂等守卫：worker 侧 isStreaming 防御 + 精确尾部诊断兜底（竞态下用户抢先发消息则 no-op）。
   */
  private lazyResumeCrashedTurn(sk: string, slot: WorkerSlot): void {
    // 恢复钩子永不抛错：它是 ensure 绑定路径上的附带检查，绝不能打断会话打开。
    // （单测里 electron.app 可能没 mock，getRunLedger/getPath 会直接 throw）
    try {
      this.lazyResumeCrashedTurnInner(sk, slot)
    } catch (error) {
      console.warn('[Recovery] 懒恢复检查跳过（不影响会话绑定）:', error)
    }
  }

  private lazyResumeCrashedTurnInner(sk: string, slot: WorkerSlot): void {
    if (!sk || slot.agentTurnActive) return
    // 崩溃即时恢复飞行中：由 handleCrashRecovery 显式续跑并记账，这里跳过防双记
    if (this.recoveryInFlight.has(sk)) return
    const ledger = getRunLedger()
    const orphan = ledger.read().find((row) => row.sessionFile === sk && typeof row.orphanedAt === 'number')
    if (!orphan) return
    if (!quickTailUnfinished(sk)) {
      // 账本说有孤儿但 jsonl 已收尾（可能崩溃发生在收尾后/前）——闭环记录，不打扰
      ledger.releaseRun(sk)
      return
    }
    const budgetFile = this.recoveryBudgetFilePath()
    const budget = readRecoveryBudget(budgetFile, sk)
    const action = decideRecovery({
      userInitiated: false,
      hasUnfinishedTurn: true,
      errorClass: 'unknown',
      budget,
    })
    if (action.action === 'give-up') {
      this.notifyRecovery({
        sessionFile: sk,
        phase: 'giveup',
        reason: action.reason,
        diagnosis: action.diagnosis,
      })
      return
    }
    if (action.action !== 'respawn-and-resume') return

    // 懒恢复发生在用户主动行为（打开会话）之后，退避纯属损失——立即执行。
    void this.requestOnSlot(slot, 'recoverTurn')
      .then((result) => {
        const payload = result as { willResume?: boolean; tailState?: string; error?: string } | null
        if (payload?.willResume) {
          writeRecoveryBudget(budgetFile, sk, recordAttempt(budget, 'unknown'))
          this.notifyRecovery({ sessionFile: sk, phase: 'resume-triggered' })
        } else if (payload?.tailState === 'settled' || payload?.tailState === 'empty') {
          // 精确诊断推翻粗判：turn 其实已收尾——闭环孤儿记录，这次不算恢复尝试
          getRunLedger().releaseRun(sk)
        }
      })
      .catch((error) => {
        console.warn('[Recovery] recoverTurn 请求失败:', error)
        this.notifyRecovery({
          sessionFile: sk,
          phase: 'resume-failed',
          reason: 'request-failed',
          diagnosis: '自动续跑请求没有到达执行进程。对话记录完整保留，手动发一条消息即可继续。',
        })
      })
  }

  async stop(): Promise<void> {
    const run = this.lifecycleChain.then(() => this.stopUnlocked())
    this.lifecycleChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private async stopUnlocked(): Promise<void> {
    const slots = [...this.pool.values()]
    this.pool.clear()
    this.foregroundPoolKey = null
    await Promise.all(slots.map((s) => disposeWorkerSlot(s, this.mainWindow)))
  }

  private requestOnSlot(
    slot: WorkerSlot,
    type: string,
    data?: WorkerRequestPayload,
  ): Promise<WorkerResponsePayload> {
    return slotRequest(slot, type, data as Record<string, unknown> | undefined)
  }

  /**
   * Workspace cwd for lazy Worker creation.
   * After cold start without ensureWorker, foreground may be empty — fall back to
   * persisted currentProject so rewind/prompt can still spawn a session Worker.
   */
  resolveWorkspaceCwd(preferred?: string | null): string | null {
    const fromPreferred = preferred?.trim()
    if (fromPreferred) return normalizeWorkspaceCwd(fromPreferred)
    if (this.cwd) return normalizeWorkspaceCwd(this.cwd)
    const fromConfig = configStore.get('currentProject')
    if (typeof fromConfig === 'string' && fromConfig.trim()) return normalizeWorkspaceCwd(fromConfig)
    return null
  }

  private async resolveSlotForRpc(sessionFile?: string | null): Promise<WorkerSlot> {
    if (sessionFile) {
      const sk = normalizeSessionKey(sessionFile)
      const bySession = this.pool.get(sk)
      if (bySession && !bySession.stopping) return bySession
      const sessionCwd = (await readSessionMetaFromFile(sessionFile))?.cwd
      const cwd = this.resolveWorkspaceCwd(sessionCwd)
      if (!cwd) throw new Error('Worker not started for session')
      // Concurrent cold RPCs share the lifecycle queue; re-check inside it so
      // only the first one creates the worker.
      await this.enqueueLifecycle(async () => {
        const live = this.pool.get(sk)
        if (live && !live.stopping) return
        await this.ensureSessionWorkerUnlocked(sessionFile, cwd)
      })
      const slot = this.pool.get(sk)
      if (!slot) throw new Error('Worker not started for session')
      return slot
    }
    const slot = this.foregroundSlot()
    if (!slot) throw new Error('Worker not started')
    return slot
  }

  private request(type: string, data?: WorkerRequestPayload): Promise<WorkerResponsePayload> {
    const sessionFile =
      data && typeof data === 'object' && 'sessionFile' in data
        ? (data as { sessionFile?: string }).sessionFile
        : undefined
    return this.resolveSlotForRpc(sessionFile).then((slot) => this.requestOnSlot(slot, type, data))
  }

  async getBackgroundRuntimeState(poolKeyOrCwd: string): Promise<WorkerState | null> {
    // Accept session key or legacy cwd
    let key = poolKeyOrCwd
    if (!this.pool.has(key) && !key.startsWith('ws:')) {
      key = workspacePoolKey(poolKeyOrCwd)
    }
    const row = await getBackgroundWorkerState(this.pool, key)
    if (!row) return null
    return (row.state as WorkerState) || null
  }

  /** Snapshot of running flags for renderer sessionRuntime */
  listSessionRuntime(): Array<{ sessionFile: string; running: boolean; cwd: string }> {
    const out: Array<{ sessionFile: string; running: boolean; cwd: string }> = []
    for (const slot of this.pool.values()) {
      if (!slot.sessionFile) continue
      out.push({
        sessionFile: slot.sessionFile,
        running: slot.agentTurnActive,
        cwd: slot.cwd,
      })
    }
    return out
  }

  /** Prompt text of the enabled session capabilities, applied from the next agent turn on. */
  async setCapabilities(sections: Record<string, string>, tools: string[], sessionFile?: string): Promise<void> {
    await this.request('setCapabilities', { sections, tools, sessionFile })
  }

  /**
   * Same, but only onto a worker that is already live for this session. A Tools-menu switch must
   * not spawn or load a process just to tell it something: the next prompt carries the set anyway.
   */
  async setCapabilitiesLive(sections: Record<string, string>, tools: string[], sessionFile?: string): Promise<boolean> {
    const sk = sessionFile ? normalizeSessionKey(sessionFile) : null
    const slot = sk ? this.pool.get(sk) : null
    if (!slot || slot.stopping) return false
    if (sk && slot.sessionFile && normalizeSessionKey(slot.sessionFile) !== sk) return false
    await this.requestOnSlot(slot, 'setCapabilities', { sections, tools, sessionFile: sk ?? undefined })
    return true
  }

  /**
   * Push the session's rendered goal section into its *live* worker.
   *
   * Never spawns a worker just to carry a goal (that would fork a process for a settings edit):
   * a missing slot means the next prompt binds one and sendGoalWithPrompt re-sends it.
   */
  async setGoal(section: string | null, sessionFile?: string): Promise<void> {
    const sk = sessionFile ? normalizeSessionKey(sessionFile) : null
    const slot = sk ? this.pool.get(sk) : this.foregroundSlot()
    if (!slot || slot.stopping) return
    if (sk && slot.sessionFile && normalizeSessionKey(slot.sessionFile) !== sk) return
    await this.requestOnSlot(slot, 'setGoal', { goal: section, sessionFile: sk ?? undefined })
  }

  async sendPrompt(text: string, sessionFile?: string): Promise<void> {
    await this.dispatchPrompt('prompt', text, sessionFile)
    // 用户手动发消息成功 = 人工接管完成：预算清零（审查报告 P1 修法：手动重试重置计数）
    if (sessionFile) {
      try {
        clearRecoveryBudget(this.recoveryBudgetFilePath(), normalizeSessionKey(sessionFile))
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * 把沉淀下来的教训规则推给 live worker（下一轮 before_agent_start 进 system section）。
   * 跟 setGoal 同样的三不原则：worker 不在不拉起、slot 对不上不硬推、失败只记日志。
   */
  async setLessonRules(rules: string | null, sessionFile?: string): Promise<void> {
    const sk = sessionFile ? normalizeSessionKey(sessionFile) : null
    const slot = sk ? this.pool.get(sk) : this.foregroundSlot()
    if (!slot || slot.stopping) return
    if (sk && slot.sessionFile && normalizeSessionKey(slot.sessionFile) !== sk) return
    try {
      await this.requestOnSlot(slot, 'setLessonRules', { rules, sessionFile: sk ?? undefined })
    } catch (error) {
      console.warn('[WorkerManager] lesson rules push failed:', error)
    }
  }

  /**
   * 让某会话按当前目标再跑一轮（目标条的「开始」和自动续跑都走这里）。
   *
   * 冷会话先唤醒再发：以前冷会话直接返回 "cold" 什么也不做，用户看到按钮点了没反应，
   * 又没有任何提示。这里把「唤醒」也归到 manager 里，IPC 层只管调用与回报结果。
   */
  async startGoalRound(sessionFile: string, text: string): Promise<GoalRoundStart> {
    if (!this.hasLiveSessionWorker(sessionFile)) {
      try {
        await this.loadSession(sessionFile)
      } catch (error) {
        console.warn('[WorkerManager] goal round could not wake a cold session:', error)
        return { started: false, reason: 'wake_failed' }
      }
    }
    if (!this.hasLiveSessionWorker(sessionFile)) return { started: false, reason: 'wake_failed' }
    await this.sendPrompt(text, sessionFile)
    return { started: true }
  }

  async continueGoal(sessionFile: string, runId: string, text: string, expectedUpdatedAt: number): Promise<boolean> {
    const key = normalizeSessionKey(sessionFile)
    const slot = this.pool.get(key)
    if (!slot || slot.stopping || slot.agentTurnActive || this.activeRuns.has(key) || this.lastSuccessfulRun.get(slot) !== runId) return false
    if (getSessionGoalStore().get(key)?.updatedAt !== expectedUpdatedAt) return false
    this.lastSuccessfulRun.delete(slot)
    const claim = this.claimRun(key, slot)
    try {
      const result = await this.requestOnSlot(slot, 'prompt', { text, sessionFile: key, onlyIfIdle: true })
      if (result.skipped !== true) return true
    } catch (error) {
      console.warn('[WorkerManager] goal continuation failed:', error)
    }
    if (this.activeRuns.get(key) === claim && !claim.runId) {
      this.activeRuns.delete(key)
      getRunLedger().releaseRun(key)
      this.applyDeferredModelReload(slot.poolKey)
    }
    return false
  }

  private async dispatchPrompt(type: 'prompt' | 'followUp', text: string, sessionFile?: string): Promise<void> {
    const slot = await this.resolveSlotForRpc(sessionFile)
    const key = normalizeSessionKey(slot.sessionFile || sessionFile || '')
    await this.pushGoalBeforeTurn(key || undefined)
    await this.pushLessonsBeforeTurn(key || undefined)
    const claim = key && !slot.stopping && !slot.agentTurnActive && !this.activeRuns.has(key)
      ? this.claimRun(key, slot)
      : null
    try {
      await this.requestOnSlot(slot, type, { text, sessionFile })
    } catch (error) {
      if (claim && this.activeRuns.get(key) === claim && !claim.runId && !slot.agentTurnActive) {
        this.activeRuns.delete(key)
        getRunLedger().releaseRun(key)
        this.applyDeferredModelReload(slot.poolKey)
      }
      throw error
    }
  }

  /**
   * 每轮都把最新的教训规则带上：跟 pushGoalBeforeTurn 放一起，
   * 远程主机和排队消息走的也是这两条路，不会漏。规则文本稳定时 worker 侧不重复追加。
   */
  private async pushLessonsBeforeTurn(sessionFile?: string): Promise<void> {
    if (!sessionFile) return
    try {
      await this.setLessonRules(buildLessonRulesSection(), sessionFile)
    } catch (error) {
      console.warn('[WorkerManager] lesson rules push before prompt failed:', error)
    }
  }
  private async pushGoalBeforeTurn(sessionFile?: string): Promise<void> {
    // Every turn starts with the session's current goal in the worker's system prompt section.
    // Doing it here (not in the IPC handler) covers the remote host and queued steering too.
    if (!sessionFile) return
    try {
      await this.setGoal(getSessionGoalStore().promptSection(sessionFile), sessionFile)
    } catch (error) {
      console.warn('[WorkerManager] goal push before prompt failed:', error)
    }
  }
  /**
   * Abort agent turn on the session's existing worker only.
   * Never ensure/create a worker just to abort (would race F1 / wrong cwd).
   */
  async abort(sessionFile: string): Promise<void> {
    const sk = normalizeSessionKey(sessionFile)
    const slot = this.pool.get(sk)
    if (!slot || slot.stopping) {
      // No live worker for this session — already idle from UI's perspective.
      return
    }
    await this.requestOnSlot(slot, 'abort', { sessionFile: sk })
  }
  async steer(text: string, sessionFile?: string): Promise<void> {
    // 与 dispatchPrompt 同款归一化：渲染层路径可能带大写盘符/反斜杠，
    // 不归一化会让 goal/lessons 推送和 worker 查找各用各的 key。
    const key = sessionFile ? normalizeSessionKey(sessionFile) : undefined
    await this.pushGoalBeforeTurn(key)
    await this.pushLessonsBeforeTurn(key)
    await this.request('steer', { text, sessionFile: key })
  }
  async followUp(text: string, sessionFile?: string): Promise<void> {
    await this.dispatchPrompt('followUp', text, sessionFile)
  }
  async clearPromptQueue(sessionFile?: string): Promise<{ steering: string[]; followUp: string[] }> {
    const r = await this.request('clearQueue', sessionFile ? { sessionFile } : {})
    return { steering: (r.steering as string[]) || [], followUp: (r.followUp as string[]) || [] }
  }
  /**
   * 立即发送排队消息。与 dispatchPrompt 同一套运行账本：空闲时这一下会开新一轮，
   * 所以要提前占住 run claim，失败回退，不让 UI 卡在“运行中”。
   */
  async flushQueue(sessionFile?: string): Promise<{ flushed: number; mode: 'steer' | 'prompt' | 'none' | 'error'; error?: string }> {
    const slot = await this.resolveSlotForRpc(sessionFile)
    const key = normalizeSessionKey(slot.sessionFile || sessionFile || '')
    await this.pushGoalBeforeTurn(key || undefined)
    const claim = key && !slot.stopping && !slot.agentTurnActive && !this.activeRuns.has(key)
      ? this.claimRun(key, slot)
      : null
    try {
      const r = await this.requestOnSlot(slot, 'flushQueue', { sessionFile })
      return {
        flushed: typeof r.flushed === 'number' ? r.flushed : 0,
        mode: (r.mode as 'steer' | 'prompt' | 'none' | 'error') || 'none',
        error: typeof r.error === 'string' ? r.error : undefined,
      }
    } catch (error) {
      if (claim && this.activeRuns.get(key) === claim && !claim.runId && !slot.agentTurnActive) {
        this.activeRuns.delete(key)
        getRunLedger().releaseRun(key)
        this.applyDeferredModelReload(slot.poolKey)
      }
      throw error
    }
  }
  async setModel(provider: string, modelId: string, sessionFile?: string): Promise<string> {
    return (await this.setModelWithThinking(provider, modelId, sessionFile)).modelId
  }
  async setModelWithThinking(provider: string, modelId: string, sessionFile?: string) {
    const response = await this.request('setModel', { provider, modelId, sessionFile })
    if (sessionFile && response.leafId !== undefined) {
      setSessionLeafOverride(sessionFile, response.leafId as string | null)
    }
    return {
      modelId: String(response.modelId || ''),
      thinkingLevel: typeof response.thinkingLevel === 'string' ? response.thinkingLevel : undefined,
      availableThinkingLevels: Array.isArray(response.availableThinkingLevels) ? response.availableThinkingLevels as string[] : undefined,
    }
  }
  async setThinkingLevel(level: string, sessionFile?: string): Promise<void> {
    const response = await this.request('setThinkingLevel', { level, sessionFile })
    if (sessionFile && response.leafId !== undefined) {
      setSessionLeafOverride(sessionFile, response.leafId as string | null)
    }
  }
  /**
   * New session for a remote client: never reuses the desktop's foreground worker, never moves
   * the foreground, and protects it from capacity eviction.
   */
  async newSessionInBackground(cwd: string): Promise<{ sessionId: string; sessionFile?: string }> {
    return this.enqueueLifecycle(() =>
      createNewSessionInPool({
        cwd,
        pool: this.pool,
        mainWindow: this.mainWindow,
        foregroundPoolKey: () => this.foregroundPoolKey,
        slotMatchesCurrentRuntime: (slot) => this.slotMatchesCurrentRuntime(slot),
        setForeground: (slot) => {
          slot.lastForegroundAt = Date.now()
        },
        onAppEvent: (payload) => this.forwardAppEvent(payload),
        onSlotExit: (slot, code) => this.handleSlotExit(slot, code),
        background: true,
      }),
    )
  }

  async newSession(cwd: string): Promise<{ sessionId: string; sessionFile?: string }> {
    const run = this.lifecycleChain.then(() =>
      createNewSessionInPool({
        cwd,
        pool: this.pool,
        mainWindow: this.mainWindow,
        foregroundPoolKey: () => this.foregroundPoolKey,
        slotMatchesCurrentRuntime: (slot) => this.slotMatchesCurrentRuntime(slot),
        setForeground: (slot) => this.setForeground(slot),
        onAppEvent: (payload) => this.forwardAppEvent(payload),
        onSlotExit: (slot, code) => this.handleSlotExit(slot, code),
      }),
    )
    this.lifecycleChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /**
   * After the source worker switches to a new session file (fork/clone), re-key
   * that slot. Foreground follows only when it still points at the source, so a
   * session the user selected meanwhile keeps both its identity and focus.
   */
  private remapSourceSlotToSessionFile(source: WorkerSlot, sessionFile: string): Promise<void> {
    return this.enqueueLifecycle(async () => {
      const sourceKey = source.poolKey
      if (source.stopping || this.pool.get(sourceKey) !== source) return
      const targetKey = await remapSessionWorkerSlot(this.pool, sourceKey, sessionFile)
      if (this.foregroundPoolKey === sourceKey) this.foregroundPoolKey = targetKey
    })
  }

  /** Run a session-replacing RPC on the bound source worker and re-key only that slot. */
  private async runSourceSessionReplacement(
    sessionFile: string,
    cwd: string,
    type: 'fork' | 'clone',
    data: WorkerRequestPayload,
  ): Promise<WorkerResponsePayload> {
    await this.focusSessionWorker(sessionFile, cwd)
    const source = this.pool.get(normalizeSessionKey(sessionFile))
    if (!source || source.stopping) throw new Error('Worker not started for session')
    source.identityOpsInFlight = (source.identityOpsInFlight ?? 0) + 1
    try {
      const r = await this.requestOnSlot(source, type, data)
      if (r.type !== 'error' && r.sessionFile) {
        await this.remapSourceSlotToSessionFile(source, String(r.sessionFile))
      }
      return r
    } finally {
      source.identityOpsInFlight = Math.max(0, (source.identityOpsInFlight ?? 1) - 1)
    }
  }

  async forkSession(opts: {
    sessionFile: string
    entryId: string
    position?: 'before' | 'at'
  }): Promise<{
    cancelled?: boolean
    error?: string
    sessionId?: string
    sessionFile?: string
    editorText?: string
    model?: string
    thinkingLevel?: string
  }> {
    const sessionCwd = (await readSessionMetaFromFile(opts.sessionFile))?.cwd
    const cwd = this.resolveWorkspaceCwd(sessionCwd)
    if (!cwd) return { error: 'worker_not_ready' }
    const r = await this.runSourceSessionReplacement(opts.sessionFile, cwd, 'fork', {
      sessionFile: opts.sessionFile,
      entryId: opts.entryId,
      position: opts.position,
    })
    if (r.type === 'error') {
      return { error: String((r as { error?: string }).error || 'fork failed') }
    }
    const sessionFile = r.sessionFile ? String(r.sessionFile) : undefined
    return {
      cancelled: !!r.cancelled,
      sessionId: r.sessionId ? String(r.sessionId) : undefined,
      sessionFile,
      editorText: r.editorText as string | undefined,
      model: r.model as string | undefined,
      thinkingLevel: r.thinkingLevel as string | undefined,
    }
  }

  async cloneSession(opts: { sessionFile: string }): Promise<{
    cancelled?: boolean
    error?: string
    sessionId?: string
    sessionFile?: string
    model?: string
    thinkingLevel?: string
  }> {
    const sessionCwd = (await readSessionMetaFromFile(opts.sessionFile))?.cwd
    const cwd = this.resolveWorkspaceCwd(sessionCwd)
    if (!cwd) return { error: 'worker_not_ready' }
    const r = await this.runSourceSessionReplacement(opts.sessionFile, cwd, 'clone', {
      sessionFile: opts.sessionFile,
    })
    if (r.type === 'error') {
      return { error: String((r as { error?: string }).error || 'clone failed') }
    }
    const sessionFile = r.sessionFile ? String(r.sessionFile) : undefined
    return {
      cancelled: !!r.cancelled,
      sessionId: r.sessionId ? String(r.sessionId) : undefined,
      sessionFile,
      model: r.model as string | undefined,
      thinkingLevel: r.thinkingLevel as string | undefined,
    }
  }

  async getForkMessages(sessionFile?: string): Promise<Array<{ entryId: string; text: string }>> {
    const r = await this.request('getForkMessages', sessionFile ? { sessionFile } : {})
    if (r.type === 'error') return []
    return (r.messages as Array<{ entryId: string; text: string }>) || []
  }

  async listSessions(cwd?: string): Promise<WorkerSessionOnDisk[]> {
    const target = (cwd || '').trim()
    const slot = await this.ensureListSlotForCwd(target)
    if (!slot) return []
    const r = await this.requestOnSlot(slot, 'listSessions', { cwd: target })
    return (r.sessions as WorkerSessionOnDisk[]) || []
  }

  /**
   * Resolve a worker slot able to list sessions for `cwd`. Prefers a live slot
   * bound to the same cwd; falls back to an environment-compatible slot (WSL
   * targets only ever use WSL workers — a host worker's SDK cannot see WSL
   * session dirs). When the target is a WSL path and no WSL worker is alive,
   * forks a WSL workspace worker so the list is not spuriously empty.
   */
  private async ensureListSlotForCwd(cwd: string): Promise<WorkerSlot | null> {
    const target = (cwd || '').trim()
    const targetIsWsl = this.isWslTargetPath(target)
    if (target) {
      const wsKey = workspacePoolKey(target)
      const byWs = this.pool.get(wsKey)
      if (byWs && !byWs.stopping && this.slotMatchesCurrentRuntime(byWs)) return byWs
      for (const slot of this.pool.values()) {
        if (!slot.stopping && slot.cwd === target && this.slotMatchesCurrentRuntime(slot)) return slot
      }
    }
    const foreground = this.foregroundSlot()
    if (foreground && !foreground.stopping && !targetIsWsl) return foreground
    for (const slot of this.pool.values()) {
      if (slot.stopping) continue
      if (targetIsWsl && !this.isWslSlot(slot)) continue
      if (!targetIsWsl && this.isWslSlot(slot)) continue
      return slot
    }
    if (targetIsWsl) return this.forkListWorkerForWsl(target)
    return null
  }

  private isWslTargetPath(cwd: string): boolean {
    // WSL 模式下 worker 一律 fork 进 WSL（forkWorkerForCwd 按 runtime 决定），
    // 宿主路径（含 sandbox 的 C:\...）也会被 windowsPathToWsl 转成 /mnt/c/...，
    // 会话同样写在 WSL 内，因此 WSL 运行时下任意路径都按 WSL 目标处理。
    // 不能再用 cwd.startsWith('/') 判 WSL：Linux/macOS 宿主下所有 POSIX 路径
    // 都会命中，导致 listSessions 误选 slot / 误 fork。宿主下只认显式 WSL UNC 路径。
    return isWslRuntimeActive() || isWslWindowsPath(cwd)
  }

  private isWslSlot(slot: WorkerSlot): boolean {
    return slot.runtime.mode === 'wsl'
  }

  /** Fork a WSL workspace worker (not foreground) purely to serve listSessions. */
  private async forkListWorkerForWsl(cwd: string): Promise<WorkerSlot | null> {
    const key = workspacePoolKey(cwd)
    const maxWorkers = readMaxSessionWorkers()
    if (this.pool.size >= maxWorkers) {
      await evictIdleWorkers(this.pool, {
        foregroundKey: this.foregroundPoolKey,
        maxWorkers: maxWorkers - 1,
        mainWindow: this.mainWindow,
      })
    }
    if (!canAcquireNewWorker(this.pool).ok) return null
    try {
      const { slot, init } = await forkWorkerForCwd(cwd, { poolKey: key, sessionFile: null })
      this.pool.set(key, slot)
      attachWorkerHandlers(slot, slot.worker, {
        mainWindow: this.mainWindow,
        getForegroundPoolKey: () => this.foregroundPoolKey,
        onAppEvent: (p) => this.forwardAppEvent(p),
        onSlotExit: (s, code) => this.handleSlotExit(s, code),
      })
      await init
      return slot
    } catch (e) {
      console.warn('[workerManager] list worker fork failed:', e)
      return null
    }
  }
  /**
   * Read-only runtime snapshot.
   * When sessionFile is set: ONLY query an existing pool slot for that session.
   * Never fall back to another session's foreground worker (would mis-report isStreaming),
   * and never ensure/create a worker just for a status poll.
   */
  async getState(sessionFile?: string, opts?: { includeTools?: boolean }): Promise<WorkerState> {
    const payload = opts?.includeTools ? { includeTools: true } : undefined
    if (sessionFile) {
      const sk = normalizeSessionKey(sessionFile)
      const slot = this.pool.get(sk)
      if (!slot || slot.stopping) {
        return {
          sessionFile: sk || sessionFile,
          isStreaming: false,
          bound: false,
        } as WorkerState
      }
      try {
        const r = await this.requestOnSlot(slot, 'getState', payload)
        const state = ((r.state as WorkerState) || {}) as WorkerState
        // Always stamp the pool identity so renderer cannot mis-attribute streaming.
        return {
          ...state,
          sessionFile: slot.sessionFile || sk,
          isStreaming: !!(state as { isStreaming?: boolean }).isStreaming || slot.agentTurnActive,
          bound: true,
        }
      } catch {
        return {
          sessionFile: slot.sessionFile || sk,
          isStreaming: slot.agentTurnActive,
          bound: true,
        } as WorkerState
      }
    }
    return ((await this.request('getState', payload ?? {})).state as WorkerState) || {}
  }
  async getCommands(): Promise<{ commands: WorkerCommandInfo[]; hasSession: boolean }> {
    const r = await this.request('getCommands')
    return { commands: (r.commands as WorkerCommandInfo[]) || [], hasSession: !!r.hasSession }
  }
  async getSessionContextPreview(sessionFile: string): Promise<WorkerContextPreview> {
    const sk = normalizeSessionKey(sessionFile)
    if (!sk) return null
    const slot = this.pool.get(sk)
    if (!slot || slot.stopping) return null
    const r = await this.requestOnSlot(slot, 'getSessionContextPreview', { sessionFile: sk })
    const preview = (r.preview as WorkerContextPreview) || null
    if (!preview) return null
    return { ...preview, sessionFile: slot.sessionFile || sk }
  }
  async getSkillsList(): Promise<WorkerSkillInfo> {
    const r = await this.request('getSkillsList')
    return (r.catalog as WorkerSkillInfo) || {
      complete: false,
      projectTrusted: false,
      effectiveSkills: [],
      candidates: [],
    }
  }
  async applySkillOverrides(changes: Array<{ key: string; enabled: boolean }>): Promise<number> {
    const r = await this.request('applySkillOverrides', { changes })
    return Number(r.count || 0)
  }
  async writeSkillDescription(key: string, description: string): Promise<string> {
    const r = await this.request('writeSkillDescription', { key, description })
    return String(r.description || '')
  }
  async transferSkill(
    key: string,
    target: 'user' | 'project',
    mode: 'copy' | 'move',
  ): Promise<{ ok: boolean; target?: string; name?: string }> {
    const r = await this.request('transferSkill', { key, target, mode })
    return { ok: r.ok === true, target: r.target as string | undefined, name: r.name as string | undefined }
  }
  async getPromptTemplatesList(): Promise<WorkerPromptTemplate[]> {
    const r = await this.request('getPromptTemplatesList')
    return (r.prompts as WorkerPromptTemplate[]) || []
  }
  async getContextPrompts(): Promise<WorkerResponsePayload> {
    return this.request('getContextPrompts')
  }
  async getExtensionCapabilities(workspaceId: string): Promise<import('./adapter-resource-inventory').RuntimeExtensionCapabilities | null> {
    const foreground = this.foregroundSlot()
    const slot = foreground?.cwd === workspaceId && this.slotMatchesCurrentRuntime(foreground) ? foreground : [...this.pool.values()].find((entry) => !entry.stopping && entry.cwd === workspaceId && this.slotMatchesCurrentRuntime(entry))
    if (!slot || slot.stopping || slot.initResolver) return null
    const response = await this.requestOnSlot(slot, 'getExtensionCapabilities')
    if (response.type === 'error') throw new Error(String(response.error))
    return { extensions: response.extensions as import('./adapter-resource-inventory').RuntimeExtensionCapabilities['extensions'] || [], errors: response.errors as import('./adapter-resource-inventory').RuntimeExtensionCapabilities['errors'] || [] }
  }
  async refreshAdapters(workspaceId: string, catalog: AdapterCatalog): Promise<void> {
    await Promise.all([...this.pool.values()]
      .filter((slot) => !slot.stopping && slot.cwd === workspaceId && this.slotMatchesCurrentRuntime(slot))
      .map((slot) => this.requestOnSlot(slot, 'refreshAdapters', { catalog })))
  }
  async reloadResources(workspaceId?: string): Promise<void> {
    const slots = [...this.pool.values()].filter((slot) => !slot.stopping && this.slotMatchesCurrentRuntime(slot) && (workspaceId === undefined || slot.cwd === workspaceId))
    if (slots.some((slot) => slot.agentTurnActive)) throw new Error('SESSION_BUSY')
    await Promise.all(slots.map(async (slot) => {
      const result = await this.requestOnSlot(slot, 'reloadResources')
      if (result.type === 'error' || result.ok !== true) throw new Error(String(result.error || 'resource reload failed'))
    }))
  }
  async getCommandCompletions(commandName: string, argumentPrefix: string): Promise<WorkerCompletionItem[]> {
    const r = await this.request('getCommandCompletions', { commandName, argumentPrefix })
    return (r.items as WorkerCompletionItem[]) || []
  }
  async getModelSettingsSnapshot(): Promise<WorkerModelRow[]> {
    const r = await this.request('getModelSettingsSnapshot')
    return (r.models as WorkerModelRow[]) || []
  }
  async getClassifierModels(): Promise<{ id: string; name: string; provider: string; available: boolean }[]> {
    const r = await this.request('getClassifierModels')
    return (r.models as { id: string; name: string; provider: string; available: boolean }[]) || []
  }
  async getModels(): Promise<WorkerModelRow[]> {
    const r = await this.request('getModels')
    return (r.models as WorkerModelRow[]) || []
  }
  /** Send one message to every live worker (e.g. settings that each session reads itself). */
  async broadcast(type: string, data?: WorkerRequestPayload): Promise<void> {
    const slots = [...this.pool.values()].filter((slot) => !slot.stopping)
    await Promise.allSettled(slots.map((slot) => this.requestOnSlot(slot, type, data)))
  }
  /**
   * 有槽位因为正在跑 turn 而把模型重载推后了：它手里的注册表还是旧的。
   * 这时 `model.list available` 不能信 worker，要回落到磁盘上的 SDK 快照。
   */
  get hasPendingModelReload(): boolean {
    for (const key of [...this.pendingModelReload]) {
      if (!this.pool.has(key)) this.pendingModelReload.delete(key)
    }
    return this.pendingModelReload.size > 0
  }

  async reloadModels(): Promise<void> {
    if (!this.isRunning) return
    // 每个活着的 worker 各持一份模型注册表：新加/改过的 provider 必须落到所有 slot，
    // 否则谁应答 model.list 谁就决定列表新旧（多会话时表现为「只有重启才更新」）。
    // 唯一例外：正在跑 turn 的槽位推迟到它结束（见 pendingModelReload）。
    for (const key of [...this.pendingModelReload]) {
      if (!this.pool.has(key)) this.pendingModelReload.delete(key)
    }
    const slots = [...this.pool.values()].filter((slot) => !slot.stopping)
    const idle: WorkerSlot[] = []
    for (const slot of slots) {
      if (this.hasPendingTurn(slot)) this.pendingModelReload.add(slot.poolKey)
      else idle.push(slot)
    }
    const results = await Promise.allSettled(idle.map((slot) => this.requestOnSlot(slot, 'reloadModels')))
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (failures.length) throw new AggregateError(failures.map((failure) => failure.reason), `Worker model reload failed: ${failures.map((failure) => failure.reason instanceof Error ? failure.reason.message : String(failure.reason)).join('; ')}`)
  }
  async getPiSettings(): Promise<Record<string, unknown>> {
    return ((await this.request('getPiSettings')).settings as Record<string, unknown>) || {}
  }
  async setPiSettings(patch: Record<string, unknown>): Promise<void> {
    await this.request('setPiSettings', { patch })
    // One worker wrote the file; each live worker holds its own dispatcher. Not awaited so a stuck
    // worker cannot stall the save. Workers started later read the saved value during init.
    if (patch.httpConnectTimeoutMs !== undefined) {
      void this.broadcast('applyHttpConnectTimeout', { timeoutMs: patch.httpConnectTimeoutMs })
    }
  }
  async getMessages(
    sessionFile: string,
    offset?: number,
    limit?: number,
    leafId?: string | null,
  ): Promise<WorkerMessagesPage> {
    const payload: Record<string, unknown> = { sessionFile, offset, limit }
    if (leafId !== undefined) payload.leafId = leafId
    const r = await this.request('getMessages', payload)
    const items = (r.items as WorkerMessagesPage['items']) || []
    return {
      items,
      sourceCount: typeof r.sourceCount === 'number' ? r.sourceCount : items.length,
      totalCount:
        typeof r.totalCount === 'number'
          ? r.totalCount
          : Array.isArray(r.items)
            ? r.items.length
            : 0,
      sessionMeta: r.sessionMeta as WorkerMessagesPage['sessionMeta'],
    }
  }
  async loadSession(
    sessionFile: string,
    opts?: { force?: boolean; cwd?: string; leafId?: string | null },
  ): Promise<{
    sessionId: string
    model?: string
    leafId?: string | null
    thinkingLevel?: string
    modelFallbackMessage?: string
  }> {
    // A session header owns its workspace identity. Foreground/config cwd is only a
    // fallback for legacy or incomplete files without a header cwd.
    const sessionCwd = (await readSessionMetaFromFile(sessionFile))?.cwd
    const cwd = this.resolveWorkspaceCwd(sessionCwd || opts?.cwd)
    if (!cwd) throw new Error('Worker not started for session')
    await this.ensureSessionWorker(sessionFile, cwd)
    // Re-apply rewound leaf tip (main override map) so agent context matches UI.
    let leafId = opts?.leafId
    if (leafId === undefined) leafId = getSessionLeafOverride(sessionFile)
    const r = await this.request('loadSession', {
      sessionFile,
      force: opts?.force === true,
      ...(leafId !== undefined ? { leafId } : {}),
    })
    const sk = normalizeSessionKey(sessionFile)
    const slot = this.pool.get(sk)
    if (slot) slot.sessionFile = sk
    return {
      sessionId: String(r.sessionId ?? ''),
      model: r.model as string | undefined,
      leafId: (r.leafId as string | null | undefined) ?? null,
      thinkingLevel: r.thinkingLevel as string | undefined,
      modelFallbackMessage: r.modelFallbackMessage as string | undefined,
    }
  }
  async renameSessionFile(sessionFile: string, title: string): Promise<{ ok: boolean; title?: string; error?: string }> {
    const r = await this.request('sessionRenameFile', { sessionFile, title })
    return { ok: !!r.ok, title: r.title as string | undefined, error: r.error as string | undefined }
  }
  async deleteSessionFile(sessionFile: string): Promise<{ ok: boolean; error?: string }> {
    return this.enqueueLifecycle(() => this.deleteSessionFileUnlocked(sessionFile))
  }

  private async deleteSessionFileUnlocked(sessionFile: string): Promise<{ ok: boolean; error?: string }> {
    const sk = normalizeSessionKey(sessionFile)
    const slot = this.pool.get(sk)
    // Offline file: no live AgentSession owns it, so never start one just to unlink.
    if (!slot || slot.stopping) return deleteOfflineSessionFile(sessionFile)
    const r = await this.requestOnSlot(slot, 'sessionDeleteFile', { sessionFile })
    if (r.ok && this.pool.get(sk) === slot && !slot.stopping) {
      const wasForeground = this.foregroundPoolKey === sk
      const replacement = typeof r.sessionFile === 'string' ? normalizeSessionKey(r.sessionFile) : ''
      let nextKey: string
      if (replacement && replacement !== sk) {
        nextKey = await remapSessionWorkerSlot(this.pool, sk, replacement)
      } else {
        // Worker reports no live replacement: keep the process as an unbound workspace slot.
        this.pool.delete(sk)
        slot.sessionFile = null
        slot.poolKey = nextWorkspacePoolKey(this.pool, slot.cwd)
        this.pool.set(slot.poolKey, slot)
        nextKey = slot.poolKey
      }
      if (wasForeground) this.foregroundPoolKey = nextKey
    }
    if (r.ok) clearSessionLeafOverride(sessionFile)
    return { ok: !!r.ok, error: r.error as string | undefined }
  }
  async getSessionTree(sessionFile?: string): Promise<{ nodes: WorkerSessionTreeNode[]; leafId: string | null; error?: string }> {
    const r = await this.request('getSessionTree', sessionFile ? { sessionFile } : {})
    return {
      nodes: (r.nodes as WorkerSessionTreeNode[]) || [],
      leafId: (r.leafId as string | null) ?? null,
      error: r.error as string | undefined,
    }
  }
  async navigateTree(
    targetId: string,
    options?: { summarize?: boolean; label?: string; sessionFile?: string },
  ): Promise<{
    cancelled: boolean
    editorText?: string
    leafId?: string | null
    sessionMeta?: { model?: string; thinkingLevel?: string }
    error?: string
  }> {
    const sessionFile = options?.sessionFile
    const r = await this.request('navigateTree', {
      targetId,
      summarize: options?.summarize,
      label: options?.label,
      ...(sessionFile ? { sessionFile } : {}),
    })
    if (r.type === 'error') {
      return {
        cancelled: true,
        error: String((r as { error?: string }).error || 'navigateTree failed'),
      }
    }
    return {
      cancelled: !!r.cancelled,
      editorText: r.editorText as string | undefined,
      leafId: (r.leafId as string | null) ?? null,
      sessionMeta: r.sessionMeta as { model?: string; thinkingLevel?: string } | undefined,
    }
  }
  async compactSession(sessionFile: string, customInstructions?: string): Promise<{ sessionId: string; tokensSaved: number }> {
    const r = await this.request('compact', { sessionFile, customInstructions })
    return { sessionId: String(r.sessionId ?? ''), tokensSaved: Number(r.tokensSaved ?? 0) }
  }

  async runExtensionCommand(text: string): Promise<void> {
    await this.request('runExtensionCommand', { text })
  }

  /**
   * 终端 CLI 对等命令（`!` shell 命令、导出、会话信息、导入）转发给持有
   * `sessionFile` 的 worker。shell 命令可能跑很久，由用户手动停止。
   * WSL 运行时下同步转换宿主机路径为 /mnt/c/...（输入/输出双向）。
   */
  async runCliCommand(
    type: 'runBash' | 'abortBash' | 'exportSession' | 'sessionInfo' | 'lastAssistantText' | 'importSession',
    data: { sessionFile: string } & Record<string, unknown>,
  ): Promise<WorkerResponsePayload> {
    const slot = await this.resolveSlotForRpc(data.sessionFile)
    const wslDistro = slot.runtime.mode === 'wsl' ? slot.runtime.distro : null
    const payload: Record<string, unknown> = { ...data }
    if (wslDistro) {
      if (typeof payload.sessionFile === 'string') payload.sessionFile = windowsPathToWsl(wslDistro, payload.sessionFile)
      if (typeof payload.outputPath === 'string') payload.outputPath = windowsPathToWsl(wslDistro, payload.outputPath)
      if (typeof payload.inputPath === 'string') payload.inputPath = windowsPathToWsl(wslDistro, payload.inputPath)
    }
    const r = await this.requestOnSlot(slot, type, payload)
    if (wslDistro) {
      if (type === 'exportSession' && typeof r.path === 'string' && r.path.startsWith('/')) {
        return { ...r, path: wslPathToWindows(wslDistro, r.path) }
      }
      if (type === 'importSession' && typeof r.sessionFile === 'string' && r.sessionFile.startsWith('/')) {
        return { ...r, sessionFile: wslPathToWindows(wslDistro, r.sessionFile) }
      }
    }
    return r
  }

  /** Pick a ready worker from the active runtime without starting a new process. */
  findReadyWorkerForPolish(sessionFile?: string | null, workspaceId?: string | null): WorkerSlot | null {
    const ready = (slot: WorkerSlot | undefined): slot is WorkerSlot =>
      !!slot && !slot.stopping && !slot.initPromise && this.slotMatchesCurrentRuntime(slot)

    const exact = sessionFile ? this.pool.get(normalizeSessionKey(sessionFile)) : undefined
    if (ready(exact)) return exact
    if (workspaceId) {
      for (const slot of this.pool.values()) {
        if (ready(slot) && workspacePathsEqual(slot.cwd, workspaceId)) return slot
      }
    }
    const foreground = this.foregroundPoolKey ? this.pool.get(this.foregroundPoolKey) : undefined
    if (ready(foreground)) return foreground
    for (const slot of this.pool.values()) {
      if (ready(slot)) return slot
    }
    return null
  }

  async startPromptPolishOnSlot(slot: WorkerSlot, payload: Record<string, unknown>): Promise<{ ok: boolean }> {
    const result = await slotRequest(slot, 'promptPolishStart', payload, { timeoutMs: 10_000 })
    return { ok: result.ok !== false }
  }

  async cancelPromptPolishOnSlot(slot: WorkerSlot, polishId: string): Promise<void> {
    if (slot.stopping) return
    await slotRequest(slot, 'promptPolishCancel', { polishId }, { timeoutMs: 5_000 }).catch(() => undefined)
  }

  respondExtensionUI(response: {
    id: string
    value?: string
    confirmed?: boolean
    cancelled?: boolean
    result?: unknown
  }): void {
    const slot = extensionUiDialogSource.get(response.id)
    extensionUiDialogSource.delete(response.id)
    remoteTap.uiResolved(response.id, 'desktop')
    if (!slot) return
    const existing = this.pool.get(slot.poolKey)
    if (!existing || existing.worker !== slot.worker || existing.stopping) return
    slot.worker.postMessage({ type: 'extension-ui-response', response })
  }

  cancelExtensionUI(id: string | undefined, reason: string): void {
    if (!id) return
    const slot = extensionUiDialogSource.get(id)
    extensionUiDialogSource.delete(id)
    remoteTap.uiResolved(id, 'desktop')
    if (!slot) return
    const existing = this.pool.get(slot.poolKey)
    if (!existing || existing.worker !== slot.worker || existing.stopping) return
    slot.worker.postMessage({ type: 'extension-ui-cancel', cancel: { id, reason } })
  }

  get isRunning(): boolean {
    return this.foregroundSlot() != null
  }

  private hasPendingTurn(slot: WorkerSlot): boolean {
    const sessionKey = normalizeSessionKey(slot.sessionFile || '')
    return slot.agentTurnActive || this.activeRuns.get(sessionKey)?.slot === slot
  }

  isWorkspaceRunning(cwd: string): boolean {
    const key = workspacePoolKey(cwd)
    return [...this.pool.values()].some((slot) => workspacePoolKey(slot.cwd) === key && this.hasPendingTurn(slot))
  }

  get hasActiveTurns(): boolean {
    for (const slot of this.pool.values()) {
      if (slot.agentTurnActive) return true
    }
    return false
  }

  async awaitReady(): Promise<void> {
    const slot = this.foregroundSlot()
    if (slot?.initPromise) await slot.initPromise.catch(() => {})
  }

  /** True when a live worker is already bound to this session (e.g. one just created in the background). */
  hasLiveSessionWorker(sessionFile: string): boolean {
    const slot = this.pool.get(normalizeSessionKey(sessionFile))
    return !!slot && !slot.stopping
  }

  get cwd(): string | null {
    return this.foregroundSlot()?.cwd ?? null
  }

  get lastSdkFallback(): boolean {
    return this.foregroundSlot()?.sdkFallback ?? false
  }

  get foregroundSessionFile(): string | null {
    return this.foregroundSlot()?.sessionFile ?? null
  }
}

async function deleteOfflineSessionFile(sessionFile: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await unlink(sessionFilePathForFs(sessionFile))
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  clearSessionLeafOverride(sessionFile)
  return { ok: true }
}

export const workerManager = new WorkerManager()
