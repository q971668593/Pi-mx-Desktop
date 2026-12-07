import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cancelPreviewPolish, startPreviewPolish, type PreviewPolishStreamChunk } from '../preview/prompt-polish-ops'
import {
  PromptPolishRunError,
  resolvePolishModel,
  runPromptPolish,
  type PolishModelLike,
  type PolishModelRuntimeLike,
  type PolishStreamEventLike,
} from './prompt-polish-runner'
import { registerPromptPolishHandlers } from './ipc/handlers/prompt-polish'
import { invokeHandler } from './ipc/registry'
import { dispatchPromptPolishChunk } from './prompt-polish-bus'

const sidecar = vi.hoisted(() => ({
  startPromptPolish: vi.fn<(payload: Record<string, unknown>) => Promise<{ ok: boolean }>>(),
  cancelPromptPolish: vi.fn().mockResolvedValue({ ok: true }),
  send: vi.fn(),
  git: vi.fn<() => Promise<{ ok: boolean; stdout: string }>>(),
}))
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), removeHandler: vi.fn() } }))
vi.mock('./window', () => ({
  getMainWindow: () => ({ isDestroyed: () => false, webContents: { send: sidecar.send } }),
}))
vi.mock('./session-preview-process', () => ({ sessionPreviewProcess: sidecar }))
vi.mock('./config-store', () => ({ configStore: { get: () => undefined } }))
vi.mock('./wsl/runtime-config', () => ({ getAgentRuntimeConfig: () => ({ mode: 'host' }), isWslRuntimeActive: () => false }))
vi.mock('./agent-dir', () => ({ resolveActiveAgentDir: () => '/agent' }))
vi.mock('./git-workspace', () => ({ runGitReadOnly: sidecar.git }))
vi.mock('./trusted-workspace', () => ({ authorizeProjectCwd: (cwd: string) => ({ ok: true, cwd }) }))
vi.mock('./session-leaf-override', () => ({ getSessionLeafOverride: () => undefined }))

describe('prompt polish IPC and sidecar handoff', () => {
  const payload = {
    polishId: 'case-ipc', draftContextKey: 'draft-A', workspaceId: '/workspace',
    encodedDraft: 'Rewrite this draft', anchorLegend: [], stagedImageNames: [],
    language: 'en', style: 'concise',
  }
  beforeEach(() => {
    vi.clearAllMocks()
    sidecar.startPromptPolish.mockResolvedValue({ ok: true })
    registerPromptPolishHandlers()
  })

  it('validates input, forwards the preview stream, and discards chunks after completion', async () => {
    await expect(invokeHandler('ipc:prompt.polish.start', { ...payload, style: 'invalid' })).rejects.toThrow('Invalid IPC input')
    await expect(invokeHandler('ipc:prompt.polish.start', { ...payload, includeContext: false, recentMessages: [{ role: 'user', text: 'omit' }] }))
      .resolves.toMatchObject({ ok: true, runner: 'preview' })
    expect(sidecar.startPromptPolish).toHaveBeenCalledWith(expect.objectContaining({
      polishId: payload.polishId, recentMessages: [], workspaceFacts: null, cwd: '/workspace',
    }))
    dispatchPromptPolishChunk({ polishId: payload.polishId, runner: 'preview', phase: 'delta', delta: 'part' })
    dispatchPromptPolishChunk({ polishId: payload.polishId, runner: 'preview', phase: 'done', text: 'finished' })
    dispatchPromptPolishChunk({ polishId: payload.polishId, runner: 'preview', phase: 'delta', delta: 'late' })
    expect(sidecar.send.mock.calls).toEqual([
      ['ipc:prompt-polish-event', expect.objectContaining({ type: 'delta', draftContextKey: 'draft-A', delta: 'part' })],
      ['ipc:prompt-polish-event', expect.objectContaining({ type: 'done', draftContextKey: 'draft-A', text: 'finished' })],
    ])
  })

  it('cancels during context gathering without starting the sidecar', async () => {
    let finishGit!: (result: { ok: boolean; stdout: string }) => void
    sidecar.git.mockImplementationOnce(() => new Promise((resolve) => { finishGit = resolve }))
    const start = invokeHandler('ipc:prompt.polish.start', payload)
    await expect(invokeHandler('ipc:prompt.polish.cancel', { polishId: payload.polishId })).resolves.toMatchObject({ cancelled: true })
    finishGit({ ok: true, stdout: '## main' })
    await start
    expect(sidecar.startPromptPolish).not.toHaveBeenCalled()
    expect(sidecar.send).toHaveBeenCalledWith('ipc:prompt-polish-event', expect.objectContaining({ type: 'cancelled' }))
  })

  it('cancels the sidecar once it has acknowledged start and drops late output', async () => {
    let acknowledge!: (result: { ok: boolean }) => void
    sidecar.startPromptPolish.mockImplementationOnce(() => new Promise((resolve) => { acknowledge = resolve }))
    const start = invokeHandler('ipc:prompt.polish.start', { ...payload, includeContext: false })
    await vi.waitFor(() => expect(sidecar.startPromptPolish).toHaveBeenCalledOnce())
    await invokeHandler('ipc:prompt.polish.cancel', { polishId: payload.polishId })
    expect(sidecar.cancelPromptPolish).not.toHaveBeenCalled()
    acknowledge({ ok: true })
    await start
    expect(sidecar.cancelPromptPolish).toHaveBeenCalledWith(payload.polishId, '/workspace')
    dispatchPromptPolishChunk({ polishId: payload.polishId, runner: 'preview', phase: 'done', text: 'late' })
    expect(sidecar.send).toHaveBeenCalledOnce()
  })
})

it('streams a stateless rewrite through the preview sidecar with the installed SDK', async () => {
  const sdk = await import('@earendil-works/pi-coding-agent')
  const agentDir = await mkdtemp(join(tmpdir(), 'pi-polish-test-'))
  const received: Array<{ model: string; tools?: unknown[]; messages: unknown[] }> = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    received.push(JSON.parse(body))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const data = { id: 'polish', object: 'chat.completion.chunk', created: 0, model: 'scripted' }
    res.write(`data: ${JSON.stringify({ ...data, choices: [{ index: 0, delta: { role: 'assistant', content: '<polished>Check the setup instructions.</polished>' }, finish_reason: null }] })}\n\n`)
    res.write(`data: ${JSON.stringify({ ...data, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  try {
    await new Promise<void>((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP address')
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { mock: {
      baseUrl: `http://127.0.0.1:${address.port}/v1`, api: 'openai-completions', apiKey: 'test-key',
      models: [{ id: 'scripted', name: 'Scripted', contextWindow: 4096, maxTokens: 1024 }],
    } } }))

    const chunks: PreviewPolishStreamChunk[] = []
    startPreviewPolish(sdk, 'test-installed-sdk', {
      polishId: 'sdk-integration', agentDir, cwd: agentDir, modelOverride: 'mock/scripted',
      encodedDraft: 'review the setup steps', language: 'en', includeContext: false,
    }, (chunk) => chunks.push(chunk))
    await vi.waitFor(() => expect(chunks.some((chunk) => ['done', 'error'].includes(chunk.phase))).toBe(true))
    expect(chunks.map((chunk) => chunk.phase)).toEqual(['start', 'delta', 'done'])
    expect(chunks.at(-1)?.text).toBe('<polished>Check the setup instructions.</polished>')
    expect(received).toHaveLength(1)
    expect(received[0]?.model).toBe('scripted')
    expect(received[0]?.tools ?? []).toEqual([])
    expect(JSON.stringify(received[0]?.messages)).toContain('<draft_to_rewrite>')
  } finally {
    cancelPreviewPolish('sdk-integration')
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(agentDir, { recursive: true, force: true })
  }
})

function createFakeRuntime(opts: {
  available?: PolishModelLike[]
  streamEvents?: PolishStreamEventLike[]
  onStream?: (model: PolishModelLike, context: unknown, options: unknown) => void
  delayMs?: number
}): PolishModelRuntimeLike {
  const models = opts.available ?? []
  return {
    getAvailableSnapshot: () => models,
    getModel: (p, id) => models.find((m) => m.provider === p && m.id === id),
    hasConfiguredAuth: () => true,
    streamSimple(model, context, options) {
      opts.onStream?.(model as PolishModelLike, context, options)
      return {
        async *[Symbol.asyncIterator]() {
          for (const ev of opts.streamEvents ?? []) {
            if (opts.delayMs) {
              await new Promise<void>((resolve, reject) => {
                const t = setTimeout(resolve, opts.delayMs)
                options?.signal?.addEventListener('abort', () => {
                  clearTimeout(t)
                  reject(new Error('Aborted'))
                })
              })
            }
            if (options?.signal?.aborted) return
            yield ev
          }
        },
      }
    },
  }
}

describe('prompt-polish-runner', () => {
  const mHeavy: PolishModelLike = { provider: 'anthropic', id: 'claude-opus-4', name: 'Claude Opus' }
  const mFast: PolishModelLike = { provider: 'anthropic', id: 'claude-haiku-4-5', name: 'Claude Haiku' }
  const mMock: PolishModelLike = { provider: 'mock', id: 'scripted', name: 'Scripted' }

  it('resolves model in priority order: explicit override > session model > pi default > fast heuristic', async () => {
    const rt = createFakeRuntime({ available: [mHeavy, mFast, mMock] })

    await expect(
      resolvePolishModel(rt, { modelOverride: 'anthropic/claude-haiku-4-5', sessionModel: 'anthropic/claude-opus-4' }),
    ).resolves.toEqual(mFast)

    await expect(
      resolvePolishModel(rt, { modelOverride: 'auto', sessionModel: 'anthropic/claude-opus-4' }),
    ).resolves.toEqual(mHeavy)

    await expect(
      resolvePolishModel(rt, { modelOverride: 'auto', sessionModel: null, defaultModelKey: 'mock/scripted' }),
    ).resolves.toEqual(mMock)

    await expect(
      resolvePolishModel(rt, { modelOverride: 'auto', sessionModel: null, defaultModelKey: null }),
    ).resolves.toEqual(mFast)
  })

  it('fails fast with structured error codes when explicit model or any credentials are missing', async () => {
    const rt = createFakeRuntime({ available: [mFast] })
    await expect(
      resolvePolishModel(rt, { modelOverride: 'openai/non-existent' }),
    ).rejects.toMatchObject({ code: 'POLISH_MODEL_NOT_FOUND' })

    const emptyRt = {
      ...createFakeRuntime({ available: [] }),
      getAvailable: async () => [],
      getModels: () => [mFast],
      hasConfiguredAuth: () => false,
    }
    await expect(resolvePolishModel(emptyRt, { modelOverride: 'auto' })).rejects.toMatchObject({
      code: 'POLISH_NO_AVAILABLE_MODEL',
    })
  })

  it('streams deltas without extended thinking and supports AbortSignal cancellation', async () => {
    let capturedOptions: Record<string, unknown> | undefined
    const rt = createFakeRuntime({
      available: [mMock],
      onStream: (_m, _ctx, opts) => {
        capturedOptions = opts as Record<string, unknown>
      },
      streamEvents: [
        { type: 'text_delta', delta: '<polished>第一段' },
        { type: 'text_delta', delta: '第二段</polished>' },
        { type: 'done' },
      ],
    })

    const deltas: string[] = []
    const onStart = vi.fn()
    const res = await runPromptPolish(
      rt,
      {
        encodedDraft: '修下这个 bug',
        anchorLegend: [],
        stagedImageNames: [],
        language: 'zh',
        style: 'concise',
        sessionModel: 'mock/scripted',
      },
      { onStart, onDelta: (d) => deltas.push(d) },
    )

    expect(onStart).toHaveBeenCalledWith('mock/scripted')
    expect(deltas).toEqual(['<polished>第一段', '第二段</polished>'])
    expect(res).toEqual({ text: '<polished>第一段第二段</polished>', resolvedModel: 'mock/scripted' })
    expect(capturedOptions?.reasoning).toBeUndefined()
    expect(capturedOptions?.temperature).toBe(0.2)

    // Reasoning models get generous maxTokens headroom so internal thinking cannot starve text output
    const mReasoning: PolishModelLike = {
      provider: 'CloseAI',
      id: 'gemini-4-neon',
      reasoning: true,
      maxTokens: 65536,
    }
    let reasoningOpts: Record<string, unknown> | undefined
    const reasoningRt = createFakeRuntime({
      available: [mReasoning],
      onStream: (_m, _ctx, opts) => {
        reasoningOpts = opts as Record<string, unknown>
      },
      streamEvents: [
        { type: 'text_delta', delta: '<analysis>1-4</analysis><polished>ok</polished>' },
        { type: 'done' },
      ],
    })
    await runPromptPolish(
      reasoningRt,
      {
        encodedDraft: '你渲染一下pcb内部的元器件也渲染出来',
        anchorLegend: [],
        stagedImageNames: [],
        language: 'zh',
        style: 'deep',
        sessionModel: 'CloseAI/gemini-4-neon',
      },
      { onDelta: () => {} },
    )
    expect(Number(reasoningOpts?.maxTokens)).toBeGreaterThanOrEqual(6144)

    // Abort mid-stream
    const slowRt = createFakeRuntime({
      available: [mMock],
      delayMs: 200,
      streamEvents: [{ type: 'text_delta', delta: 'late' }],
    })
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 20)
    await expect(
      runPromptPolish(
        slowRt,
        {
          encodedDraft: 'check slow',
          anchorLegend: [],
          stagedImageNames: [],
          language: 'en',
          style: 'concise',
        },
        { onDelta: () => {} },
        ac.signal,
      ),
    ).rejects.toBeInstanceOf(PromptPolishRunError)
  })
})
