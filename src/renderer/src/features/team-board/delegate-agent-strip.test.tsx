import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@renderer/lib/i18n'
import { DelegateAgentStrip } from './delegate-agent-strip'
import { resetDelegateRosterForTest } from '@renderer/lib/delegate-roster'

const mocks = vi.hoisted(() => ({
  openDelegateSessionPreview: vi.fn(),
  invoke: vi.fn(),
  identity: { sessionFile: '/sessions/parent.jsonl', sessionId: 's1' } as { sessionFile: string | null; sessionId: string | null },
}))
vi.mock('@renderer/lib/delegate-session-navigation', () => ({
  openDelegateSessionPreview: mocks.openDelegateSessionPreview,
}))
vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: mocks.invoke },
  onAppEvent: () => () => {},
}))
vi.mock('@renderer/stores/pane-session-context', () => ({
  usePaneSessionIdentity: () => mocks.identity,
}))

type Lane = {
  runId: string
  agent: string
  task: string
  state: string
  startedAt?: number
  durationMs?: number
  sessionFile: string | null
  activity?: { tool: string; at: number }
}

function lane(overrides: Partial<Lane> & { runId: string }): Lane {
  return {
    agent: 'researcher',
    task: '看代码',
    state: 'running',
    startedAt: Date.now() - 60_000,
    sessionFile: '/tmp/x.session.jsonl',
    ...overrides,
  }
}

function mockLanes(runs: Lane[]) {
  mocks.invoke.mockImplementation((channel: string) => {
    if (channel === 'delegate.sessionRuns') return Promise.resolve({ runs })
    if (channel === 'delegate.roster') return Promise.resolve({ entries: [], generatedAt: Date.now() })
    return Promise.resolve(null)
  })
}

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.openDelegateSessionPreview.mockResolvedValue(true)
  mocks.identity.sessionFile = '/sessions/parent.jsonl'
  localStorage.clear()
  resetDelegateRosterForTest()
  if (i18n.language !== 'zh') await i18n.changeLanguage('zh')
})
afterEach(cleanup)

describe('DelegateAgentStrip', () => {
  it('renders nothing when the session never delegated', () => {
    mockLanes([])
    const { container } = render(<DelegateAgentStrip />)
    expect(container).toBeEmptyDOMElement()
  })

  it('常驻：全部完成后条仍在，计数为历史总数', async () => {
    mockLanes([lane({ runId: 'del_1', state: 'completed', durationMs: 30_000 })])
    render(<DelegateAgentStrip />)
    await waitFor(() => expect(screen.getByText(/1 个子 Agent/)).toBeInTheDocument())
  })

  it('默认收起，点击展开显示成员行与时长', async () => {
    mockLanes([lane({ runId: 'del_1' }), lane({ runId: 'del_2', task: '另一件事' })])
    render(<DelegateAgentStrip />)
    await waitFor(() => expect(screen.getByText(/2 个子 Agent 在跑/)).toBeInTheDocument())
    expect(screen.queryByTitle(/看代码/)).toBeNull()
    fireEvent.click(screen.getByText(/2 个子 Agent 在跑/))
    await waitFor(() => expect(screen.getAllByTitle(/看代码/).length).toBeGreaterThan(0))
    expect(screen.getAllByText(/1m0s/).length).toBeGreaterThan(0)
  })

  it('失败状态红色高亮且排在完成之前', async () => {
    mockLanes([
      lane({ runId: 'del_1', state: 'completed', task: '完成了的', durationMs: 5000 }),
      lane({ runId: 'del_2', state: 'failed', task: '挂掉的', durationMs: 3000 }),
    ])
    render(<DelegateAgentStrip />)
    await waitFor(() => screen.getByText(/2 个子 Agent/))
    fireEvent.click(screen.getByText(/2 个子 Agent/))
    await waitFor(() => expect(screen.getByTitle('挂掉的')).toBeInTheDocument())
    const rows = screen.getAllByRole('button').filter((el) => el.title === '挂掉的' || el.title === '完成了的')
    expect(rows[0].title).toBe('挂掉的')
  })

  it('点击成员行打开子会话预览', async () => {
    mockLanes([lane({ runId: 'del_1' })])
    render(<DelegateAgentStrip />)
    await waitFor(() => screen.getByText(/1 个子 Agent/))
    fireEvent.click(screen.getByText(/1 个子 Agent/))
    const row = await screen.findByTitle(/看代码/)
    fireEvent.click(row)
    await waitFor(() => expect(mocks.openDelegateSessionPreview).toHaveBeenCalledTimes(1))
    expect(mocks.openDelegateSessionPreview.mock.calls[0][0]).toMatchObject({ runId: 'del_1', agent: 'researcher' })
  })

  it('换会话后重新拉取，旧会话的兵不带过来', async () => {
    mockLanes([lane({ runId: 'del_1' })])
    const { rerender } = render(<DelegateAgentStrip />)
    await waitFor(() => expect(screen.getByText(/1 个子 Agent/)).toBeInTheDocument())
    mocks.identity.sessionFile = '/sessions/other.jsonl'
    mockLanes([])
    rerender(<DelegateAgentStrip />)
    await waitFor(() => expect(screen.queryByText(/个子 Agent/)).toBeNull())
  })
})
