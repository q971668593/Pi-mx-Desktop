import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearPendingSessionConfigForTests,
  trackPendingSessionConfig,
  waitForPendingSessionConfig,
} from './session-config-barrier'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), afterPromptSent: vi.fn(async () => {}) }))
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: mocks.invoke } }))
vi.mock('@renderer/stores/ui-store', () => ({
  useUIStore: { getState: () => ({ historySessionFile: '/sessions/a.jsonl' }) },
}))
vi.mock('@renderer/lib/session-capabilities', () => ({ currentSessionCapabilities: () => ({}) }))
vi.mock('@renderer/lib/session-display-meta', () => ({ getDisplayMetaGeneration: () => 7 }))
vi.mock('@renderer/lib/after-prompt-sent', () => ({ afterPromptSent: mocks.afterPromptSent }))

import { sendComposerPrompt } from './send-composer-prompt'

describe('session-config-barrier', () => {
  afterEach(() => {
    clearPendingSessionConfigForTests()
    vi.clearAllMocks()
  })

  it('waits for an in-flight model.set on the same session before returning', async () => {
    const order: string[] = []
    let release!: () => void
    const pending = new Promise<string>((resolve) => {
      release = () => {
        order.push('model.set:done')
        resolve('CloseAI/new-model')
      }
    })

    trackPendingSessionConfig('D:/proj/sessions/a.jsonl', pending)
    const waiter = waitForPendingSessionConfig('d:\\proj\\sessions\\a.jsonl').then(() => {
      order.push('prompt.send:ready')
    })

    await Promise.resolve()
    expect(order).toEqual([])

    release()
    await waiter
    expect(order).toEqual(['model.set:done', 'prompt.send:ready'])
  })

  it('defers the actual composer prompt dispatch until both same-session config requests settle', async () => {
    let finishModel!: () => void
    let finishThinking!: () => void
    trackPendingSessionConfig('/sessions/a.jsonl', new Promise<void>((resolve) => { finishModel = resolve }))
    trackPendingSessionConfig('/sessions/a.jsonl', new Promise<void>((resolve) => { finishThinking = resolve }))
    const bind = { model: 'CloseAI/new-model', thinkingLevel: 'high' }
    mocks.invoke.mockResolvedValue(bind)
    const send = sendComposerPrompt('prompt')

    finishModel()
    await Promise.resolve()
    expect(mocks.invoke).not.toHaveBeenCalled()
    finishThinking()
    await expect(send).resolves.toBe(true)
    expect(mocks.invoke).toHaveBeenCalledWith('prompt.send', expect.objectContaining({
      text: 'prompt',
      sessionFile: '/sessions/a.jsonl',
    }))
    expect(mocks.afterPromptSent).toHaveBeenCalledWith(bind, {
      sessionFile: '/sessions/a.jsonl',
      expectedGeneration: 7,
    })
  })

  it('does not block a different session', async () => {
    const never = new Promise<void>(() => {})
    trackPendingSessionConfig('/sessions/a.jsonl', never)
    await expect(waitForPendingSessionConfig('/sessions/b.jsonl', 50)).resolves.toBeUndefined()
  })
})
