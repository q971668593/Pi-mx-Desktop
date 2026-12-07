import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { usageSummarySchema } from '../schemas'

// 本地多路复用：preload 白名单在 packages/shared（并行开发禁改），
// usage.logs / usage.requestDetail 走 ipc:usage.summary 通道 + op 字段。
// 这里直接对 zod schema 预校验后的请求体调用 handler，验证分流与路径授权。
const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (req: Record<string, unknown>) => Promise<unknown>>(),
  agentDir: '',
  usageSummary: vi.fn(),
  usageLogs: vi.fn(),
  usageRequestDetail: vi.fn(),
}))

vi.mock('../registry', () => ({
  registerHandler: (channel: string, fn: (req: Record<string, unknown>) => Promise<unknown>) => {
    mocks.handlers.set(channel, fn)
  },
  registerHandlerWithSchema: (
    channel: string,
    _schema: unknown,
    fn: (req: Record<string, unknown>) => Promise<unknown>,
  ) => {
    mocks.handlers.set(channel, fn)
  },
}))
vi.mock('../../agent-dir', () => ({
  resolveActiveAgentDir: () => mocks.agentDir,
}))
vi.mock('../../session-preview-process', () => ({
  sessionPreviewProcess: {
    usageSummary: (...args: unknown[]) => mocks.usageSummary(...args),
    usageLogs: (...args: unknown[]) => mocks.usageLogs(...args),
    usageRequestDetail: (...args: unknown[]) => mocks.usageRequestDetail(...args),
  },
}))

import { registerUsageHandlers } from './usage'

describe('usage IPC handlers', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    mocks.usageSummary.mockReset()
    mocks.usageLogs.mockReset()
    mocks.usageRequestDetail.mockReset()
    const dir = mkdtempSync(join(tmpdir(), 'pi-usage-ipc-'))
    mkdirSync(join(dir, 'sessions', '--proj--'), { recursive: true })
    mocks.agentDir = dir
    registerUsageHandlers()
  })

  it('should_forward_usage_logs_with_computed_day_window', async () => {
    mocks.usageLogs.mockResolvedValue({ totalCount: 0, offset: 0, limit: 50, rows: [], facets: { models: [], projects: [], apis: [] } })
    const handler = mocks.handlers.get('ipc:usage.summary')!
    await handler({ op: 'logs', days: 7, model: 'anthropic/claude-opus-4-6', status: 'ok', offset: 0, limit: 50 })

    expect(mocks.usageLogs).toHaveBeenCalledWith(
      expect.objectContaining({
        agentDir: mocks.agentDir,
        model: 'anthropic/claude-opus-4-6',
        status: 'ok',
        offset: 0,
        limit: 50,
      }),
    )
  })

  it('should_authorize_sessionFile_inside_session_roots_and_reject_outside_files', async () => {
    const allowed = join(mocks.agentDir, 'sessions', '--proj--', 'valid.jsonl')
    writeFileSync(allowed, '{}\n')
    mocks.usageRequestDetail.mockResolvedValue({ entryId: 'e1' })

    const handler = mocks.handlers.get('ipc:usage.summary')!
    const okRes = await handler({ op: 'requestDetail', sessionFile: allowed, entryId: 'e1' })
    expect(okRes).toEqual({ entryId: 'e1' })

    const outside = join(tmpdir(), 'secret-outside.jsonl')
    writeFileSync(outside, '{}\n')
    await expect(handler({ op: 'requestDetail', sessionFile: outside, entryId: 'e1' })).rejects.toThrow(/untrusted_session_file/)
  })

  it('should_accept_multiplexed_op_fields_in_schema', () => {
    // schema 放行 op / sessionFile / entryId（否则多路复用在入口就被剥掉）
    const parsed = usageSummarySchema.parse({ op: 'logs', sessionFile: 'a.jsonl', entryId: 'e1', days: 7 })
    expect(parsed.op).toBe('logs')
    expect(parsed.sessionFile).toBe('a.jsonl')
    expect(parsed.entryId).toBe('e1')
  })
})
