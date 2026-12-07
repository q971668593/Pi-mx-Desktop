import { describe, expect, it } from 'vitest'
import { classifyTailState, executeCrashRecovery, extractMessages } from './worker-crash-recovery'

const userMsg = { role: 'user', content: [{ type: 'text', text: 'hi' }] }
const assistantText = { role: 'assistant', content: [{ type: 'text', text: 'done' }] }
const assistantWithToolCall = (id: string, name = 'bash') => ({
  role: 'assistant',
  content: [{ type: 'toolCall', id, name, arguments: {} }],
})
const toolResultFor = (id: string) => ({
  role: 'toolResult',
  toolCallId: id,
  content: [{ type: 'text', text: 'ok' }],
})

describe('classifyTailState', () => {
  it('empty session', () => {
    expect(classifyTailState([]).kind).toBe('empty')
  })

  it('user message last → awaiting reply', () => {
    expect(classifyTailState([userMsg]).kind).toBe('awaiting-user-reply')
    expect(classifyTailState([userMsg, assistantText, userMsg]).kind).toBe('awaiting-user-reply')
  })

  it('assistant text last → settled', () => {
    expect(classifyTailState([userMsg, assistantText]).kind).toBe('settled')
  })

  it('assistant with paired toolCall then toolResult → settled', () => {
    const msgs = [userMsg, assistantWithToolCall('t1'), toolResultFor('t1'), assistantText]
    expect(classifyTailState(msgs).kind).toBe('settled')
  })

  it('assistant with dangling toolCall → dangling-tool-calls', () => {
    const msgs = [userMsg, assistantWithToolCall('t1')]
    const st = classifyTailState(msgs)
    expect(st.kind).toBe('dangling-tool-calls')
    if (st.kind === 'dangling-tool-calls') {
      expect(st.toolCalls).toEqual([{ id: 't1', name: 'bash' }])
    }
  })

  it('multiple toolCalls: only unpaired ones are dangling', () => {
    const msgs = [
      userMsg,
      {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 't1', name: 'bash' },
          { type: 'toolCall', id: 't2', name: 'read' },
        ],
      },
      toolResultFor('t1'),
    ]
    const st = classifyTailState(msgs)
    expect(st.kind).toBe('dangling-tool-calls')
    if (st.kind === 'dangling-tool-calls') {
      expect(st.toolCalls).toEqual([{ id: 't2', name: 'read' }])
    }
  })

  it('toolResult last means model never answered → awaiting continuation', () => {
    const msgs = [userMsg, assistantWithToolCall('t1'), toolResultFor('t1')]
    expect(classifyTailState(msgs).kind).toBe('awaiting-user-reply')
  })
})

describe('extractMessages', () => {
  it('filters only message entries', () => {
    const entries = [
      { type: 'session', id: 'x' },
      { type: 'message', message: userMsg },
      { type: 'model_change' },
      { type: 'message', message: assistantText },
    ]
    expect(extractMessages(entries as never)).toHaveLength(2)
  })
})

describe('executeCrashRecovery', () => {
  function makeSession(messages: Array<Record<string, unknown>>) {
    const appended: unknown[] = []
    const sent: Array<{ message: unknown; options: unknown }> = []
    const session = {
      sessionManager: {
        // 与 SDK 1.8 真实方法名一致：buildSessionContext 优先
        buildSessionContext: () => ({ messages }),
        getEntries: () => messages.map((m) => ({ type: 'message', message: m })),
        appendMessage: (msg: unknown) => {
          appended.push(msg)
          return 'id-' + appended.length
        },
      },
      sendCustomMessage: async (message: never, options: never) => {
        sent.push({ message, options })
      },
    }
    return { session, appended, sent }
  }

  it('settled session: no injection, no resume', async () => {
    const { session, appended, sent } = makeSession([userMsg, assistantText])
    const r = await executeCrashRecovery(session as never)
    expect(r.resumed).toBe(false)
    expect(r.tailState).toBe('settled')
    expect(appended).toHaveLength(0)
    expect(sent).toHaveLength(0)
  })

  it('awaiting-user-reply: resumes without injection', async () => {
    const { session, appended, sent } = makeSession([userMsg])
    const r = await executeCrashRecovery(session as never)
    expect(r.resumed).toBe(true)
    expect(r.injectedToolResults).toBe(0)
    expect(appended).toHaveLength(0)
    expect(sent).toHaveLength(1)
    // 续跑通道必须是 custom+triggerTurn，不是 steer/prompt
    expect((sent[0].message as { customType: string }).customType).toBe('crash-recovery')
    expect((sent[0].message as { display: boolean }).display).toBe(false)
    expect((sent[0].options as { triggerTurn: boolean }).triggerTurn).toBe(true)
  })

  it('dangling toolCall: injects synthetic toolResult then resumes', async () => {
    const { session, appended, sent } = makeSession([userMsg, assistantWithToolCall('t1')])
    const r = await executeCrashRecovery(session as never)
    expect(r.tailState).toBe('dangling-tool-calls')
    expect(r.injectedToolResults).toBe(1)
    expect(r.resumed).toBe(true)
    const injected = appended[0] as { role: string; toolCallId: string; isError: boolean }
    expect(injected.role).toBe('toolResult')
    expect(injected.toolCallId).toBe('t1')
    expect(injected.isError).toBe(true)
    expect(sent).toHaveLength(1)
  })

  it('injection failure aborts before resume attempt', async () => {
    const { session } = makeSession([userMsg, assistantWithToolCall('t1')])
    session.sessionManager.appendMessage = () => {
      throw new Error('disk full')
    }
    const r = await executeCrashRecovery(session as never)
    expect(r.resumed).toBe(false)
    expect(r.error).toContain('inject-toolResult-failed')
  })

  it('resume failure is reported not thrown', async () => {
    const { session } = makeSession([userMsg])
    session.sendCustomMessage = async () => {
      throw new Error('API 500')
    }
    const r = await executeCrashRecovery(session as never)
    expect(r.resumed).toBe(false)
    expect(r.error).toContain('trigger-turn-failed')
  })
})
