import { describe, expect, it, vi } from 'vitest'
const send = vi.hoisted(() => vi.fn())
vi.mock('./worker-transport.js', () => ({ sendToMain: send }))
import { knowledgeToolsExtension, handleKnowledgeToolResponse } from './worker-knowledge-tools'

describe('knowledge worker tool', () => {
  it('registers a knowledge tool and routes a save request', async () => {
    let tool: any
    ;(knowledgeToolsExtension as any).factory({ registerTool: (value: unknown) => { tool = value } })
    expect(tool.name).toBe('knowledge')
    const request = tool.execute('id', { action: 'save', scope: 'global', folderName: 'WebP', body: '# t' })
    const message = send.mock.calls.at(-1)![0]
    expect(message).toMatchObject({
      type: 'knowledge-tool-request',
      args: { action: 'save', scope: 'global', folderName: 'WebP', body: '# t' },
    })
    await handleKnowledgeToolResponse({ type: 'knowledge-tool-response', callId: message.callId, result: { content: [{ type: 'text', text: '{"ok":true}' }] } } as any)
    const out = await request
    expect(out.content[0].text).toBe('{"ok":true}')
  })

  it('surfaces handler errors as thrown errors', async () => {
    let tool: any
    ;(knowledgeToolsExtension as any).factory({ registerTool: (value: unknown) => { tool = value } })
    const request = tool.execute('id', { action: 'save', folderName: 'x' })
    const message = send.mock.calls.at(-1)![0]
    await handleKnowledgeToolResponse({ type: 'knowledge-tool-response', callId: message.callId, result: { content: [{ type: 'text', text: 'already_exists' }], isError: true } } as any)
    await expect(request).rejects.toThrow('already_exists')
  })
})
