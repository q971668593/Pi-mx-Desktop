/**
 * IPC handlers for Context-Aware Prompt Polish:
 *   - `ipc:prompt.polish.start`
 *   - `ipc:prompt.polish.cancel`
 *
 * Routing strategy:
 *   1. Gather optional lightweight Git facts within a strict 400ms latency cap (never blocks TTFT on slow WSL /mnt/* mounts).
 *   2. Use the resident sidecar (`preview.mjs` on Host or `preview-wsl.mjs` on WSL/SSH) without acquiring or changing the session worker.
 *   3. Stream chunks back on the dedicated `ipc:prompt-polish-event` channel, fully decoupled from main-session `AppEvent` and `.jsonl`.
 */
import { basename } from 'node:path'
import { BrowserWindow } from 'electron'
import {
  normalizePromptPolishConfig,
  type PolishWorkspaceFacts,
  type PromptPolishErrorCode,
  type PromptPolishStreamEvent,
} from '@shared/prompt-polish-types'
import { isSshDistro } from '@shared/wsl-path'
import { unquoteGitPath } from '@shared/git-path'
import { configStore } from '../../config-store'
import { resolveActiveAgentDir } from '../../agent-dir'
import { getMainWindow } from '../../window'
import { sessionPreviewProcess } from '../../session-preview-process'
import { getAgentRuntimeConfig, isWslRuntimeActive } from '../../wsl/runtime-config'
import { getSessionLeafOverride } from '../../session-leaf-override'
import { runGitReadOnly } from '../../git-workspace'
import { registerPromptPolishListener } from '../../prompt-polish-bus'
import { authorizeProjectCwd, authorizeTrustedSessionFile } from '../../trusted-workspace'
import { registerHandlerWithSchema } from '../registry'
import { promptPolishCancelSchema, promptPolishStartSchema } from '../schemas'

export const PROMPT_POLISH_EVENT_CHANNEL = 'ipc:prompt-polish-event'
const GIT_FACTS_TIMEOUT_MS = 400
const POLISH_HARD_TIMEOUT_MS = 60_000

interface ActivePolishJob {
  polishId: string
  draftContextKey: string
  cancelBackend: () => void
  unsubscribe: () => void
  timer: ReturnType<typeof setTimeout>
  finished: boolean
}

const activeJobs = new Map<string, ActivePolishJob>()

function emitPolishEvent(event: PromptPolishStreamEvent): void {
  const win = getMainWindow() ?? BrowserWindow.getAllWindows()[0]
  if (!win || win.isDestroyed()) return
  win.webContents.send(PROMPT_POLISH_EVENT_CHANNEL, event)
}

function cleanupJob(polishId: string): ActivePolishJob | undefined {
  const job = activeJobs.get(polishId)
  if (!job) return undefined
  activeJobs.delete(polishId)
  job.finished = true
  clearTimeout(job.timer)
  job.unsubscribe()
  return job
}

async function gatherWorkspaceFactsFast(cwd: string | null): Promise<PolishWorkspaceFacts | null> {
  if (!cwd) return null
  const runtime = getAgentRuntimeConfig()
  const runtimeMode: 'host' | 'wsl' | 'ssh' =
    runtime.mode === 'wsl'
      ? isSshDistro(runtime.distro)
        ? 'ssh'
        : 'wsl'
      : 'host'

  const projectName = basename(cwd.replace(/[\\/]+$/, '')) || cwd
  const baseFacts: PolishWorkspaceFacts = { projectName, runtimeMode }

  // SSH workspaces cannot be probed with local Windows git; return project/runtime facts immediately.
  if (runtimeMode === 'ssh') return baseFacts

  let timeoutId: ReturnType<typeof setTimeout> | null = null
  try {
    // Lightweight single git call (`status --porcelain -b`): never computes full diffs.
    const gitTask = runGitReadOnly(cwd, ['status', '--porcelain', '-b', '-unormal'], {
      timeout: GIT_FACTS_TIMEOUT_MS,
    }).catch(() => null)
    const statusRes = await Promise.race([
      gitTask,
      new Promise<null>((resolve) => {
        timeoutId = setTimeout(() => resolve(null), GIT_FACTS_TIMEOUT_MS)
      }),
    ])
    if (!statusRes || !statusRes.ok) return baseFacts
    const lines = statusRes.stdout.split(/\r?\n/).filter(Boolean)
    let gitBranch: string | undefined
    const changedFiles: string[] = []
    for (const line of lines) {
      if (line.startsWith('## ')) {
        const rawHead = line.slice(3).trim()
        const head = rawHead.split('...')[0]?.replace(/^No commits yet on\s+/i, '').trim()
        if (head && head !== 'HEAD (no branch)') gitBranch = head
        continue
      }
      if (line.length > 3 && changedFiles.length < 15) {
        const rawPath = line.slice(3).trim()
        const renamed = rawPath.includes(' -> ') ? rawPath.split(' -> ').pop() || rawPath : rawPath
        const decoded = unquoteGitPath(renamed)
        if (decoded) changedFiles.push(decoded)
      }
    }
    return {
      ...baseFacts,
      ...(gitBranch ? { gitBranch } : {}),
      ...(changedFiles.length > 0 ? { changedFiles } : {}),
    }
  } catch {
    return baseFacts
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}

export function registerPromptPolishHandlers(): void {
  registerHandlerWithSchema('ipc:prompt.polish.start', promptPolishStartSchema, async (req) => {
    const polishId = req.polishId
    const draftContextKey = req.draftContextKey

    const runner = 'preview' as const
    if (activeJobs.has(polishId)) {
      return { ok: false, polishId, runner, code: 'POLISH_FAILED', error: 'Duplicate prompt polish ID' }
    }

    let startRequest: Promise<{ ok: boolean }> | undefined
    let cwd: string | undefined
    const cancelBackend = () => {
      // Wait for the sidecar to install its AbortController before sending cancel.
      if (startRequest) {
        void startRequest.then(() => sessionPreviewProcess.cancelPromptPolish(polishId, cwd)).catch(() => undefined)
      }
    }

    const finishAndEmit = (event: PromptPolishStreamEvent) => {
      const job = activeJobs.get(polishId)
      if (!job || job.finished) return
      if (event.type === 'done' || event.type === 'error' || event.type === 'cancelled') {
        cleanupJob(polishId)
      }
      emitPolishEvent(event)
    }

    const unsubscribe = registerPromptPolishListener(polishId, (chunk) => {
      if (chunk.phase === 'start') {
        finishAndEmit({
          type: 'start',
          polishId,
          draftContextKey,
          resolvedModel: chunk.resolvedModel || '',
          runner: chunk.runner,
        })
      } else if (chunk.phase === 'delta') {
        if (chunk.delta) {
          finishAndEmit({
            type: 'delta',
            polishId,
            draftContextKey,
            delta: chunk.delta,
          })
        }
      } else if (chunk.phase === 'done') {
        finishAndEmit({
          type: 'done',
          polishId,
          draftContextKey,
          text: chunk.text || '',
          resolvedModel: chunk.resolvedModel || '',
          runner: chunk.runner,
        })
      } else if (chunk.phase === 'cancelled') {
        finishAndEmit({
          type: 'cancelled',
          polishId,
          draftContextKey,
        })
      } else {
        finishAndEmit({
          type: 'error',
          polishId,
          draftContextKey,
          code: (chunk.code as PromptPolishErrorCode) || 'POLISH_FAILED',
          message: chunk.message || 'Prompt polish failed',
        })
      }
    })

    const timer = setTimeout(() => {
      const timedOut = cleanupJob(polishId)
      if (!timedOut) return
      timedOut.cancelBackend()
      emitPolishEvent({
        type: 'error',
        polishId,
        draftContextKey,
        code: 'POLISH_TIMEOUT',
        message: 'Prompt polish timed out',
      })
    }, POLISH_HARD_TIMEOUT_MS)

    const job: ActivePolishJob = { polishId, draftContextKey, cancelBackend, unsubscribe, timer, finished: false }
    activeJobs.set(polishId, job)

    try {
      const storedConfig = normalizePromptPolishConfig(configStore.get('promptPolish'))
      const includeContext = req.includeContext ?? storedConfig.includeContext
      const modelOverride = req.modelOverride?.trim() || storedConfig.model
      const workspaceAuth = req.workspaceId ? authorizeProjectCwd(req.workspaceId) : null
      const authorizedCwd = workspaceAuth?.ok ? workspaceAuth.cwd : null
      const sessionAuth = req.sessionFile
        ? await authorizeTrustedSessionFile(authorizedCwd ?? req.workspaceId ?? undefined, req.sessionFile)
        : null
      const authorizedSessionFile = sessionAuth?.ok ? sessionAuth.sessionFile : null
      if (job.finished) return { ok: true, polishId, runner }

      const workspaceFacts = includeContext ? await gatherWorkspaceFactsFast(authorizedCwd) : null
      if (job.finished) return { ok: true, polishId, runner }

      const wsl = isWslRuntimeActive()
      cwd = authorizedCwd ?? (wsl ? undefined : process.cwd())
      const leafId = authorizedSessionFile ? getSessionLeafOverride(authorizedSessionFile) : undefined
      startRequest = sessionPreviewProcess.startPromptPolish({
        polishId,
        encodedDraft: req.encodedDraft,
        anchorLegend: req.anchorLegend,
        stagedImageNames: req.stagedImageNames,
        language: req.language,
        style: req.style,
        modelOverride,
        sessionModel: req.sessionModel ?? null,
        recentMessages: includeContext ? req.recentMessages ?? [] : [],
        workspaceFacts,
        includeContext,
        proseChars: req.proseChars,
        agentDir: wsl ? '' : resolveActiveAgentDir(),
        ...(cwd ? { cwd } : {}),
        sessionFile: authorizedSessionFile ?? '',
        ...(leafId !== undefined ? { leafId } : {}),
      })
      const result = await startRequest
      if (!result.ok) throw new Error('Prompt polish sidecar did not start')
      return { ok: true, polishId, runner }
    } catch (error) {
      if (job.finished) return { ok: true, polishId, runner }
      cleanupJob(polishId)
      const msg = error instanceof Error ? error.message : String(error)
      const code: PromptPolishErrorCode = msg.includes('POLISH_NO_AVAILABLE_MODEL')
        ? 'POLISH_NO_AVAILABLE_MODEL'
        : msg.includes('POLISH_MODEL_NOT_FOUND')
          ? 'POLISH_MODEL_NOT_FOUND'
          : 'POLISH_FAILED'
      emitPolishEvent({
        type: 'error',
        polishId,
        draftContextKey,
        code,
        message: msg,
      })
      return { ok: false, polishId, runner, code, error: msg }
    }
  })

  registerHandlerWithSchema('ipc:prompt.polish.cancel', promptPolishCancelSchema, async (req) => {
    const job = cleanupJob(req.polishId)
    if (!job) return { ok: true, cancelled: false }
    job.cancelBackend()
    emitPolishEvent({
      type: 'cancelled',
      polishId: req.polishId,
      draftContextKey: job.draftContextKey,
    })
    return { ok: true, cancelled: true }
  })
}
