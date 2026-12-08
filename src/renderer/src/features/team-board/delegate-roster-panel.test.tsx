import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import '@renderer/lib/i18n'
import { DelegateRosterPanel, useDelegateRosterCounts, type RosterEntry } from './delegate-roster-panel'
import { resetDelegateRosterForTest } from '@renderer/lib/delegate-roster'
import { useUIStore } from '@renderer/stores/ui-store'
import { renderHook } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  openDelegateSessionPreview: vi.fn().mockResolvedValue(true),
  invoke: vi.fn(),
}))
vi.mock('@renderer/lib/delegate-session-navigation', () => ({
  openDelegateSessionPreview: mocks.openDelegateSessionPreview,
}))
vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: mocks.invoke },
}))

function entry(overrides: Partial<RosterEntry> & { runId: string }): RosterEntry {
  return {
    agent: 'researcher',
    task: '看代码',
    state: 'running',
    startedAt: Date.now() - 60_000,
    ownerSessionFile: '/sessions/parent.jsonl',
    sessionFile: '/tmp/x.session.jsonl',
    activity: { tool: 'bash', at: Date.now() },
    ...overrides,
  }
}

function mockRoster(entries: RosterEntry[]) {
  mocks.invoke.mockImplementation((channel: string) => {
    if (channel === 'delegate.roster') return Promise.resolve({ entries, generatedAt: Date.now() })
    return Promise.resolve(null)
  })
}

beforeEach(() => {
  localStorage.clear()
  resetDelegateRosterForTest()
  mocks.invoke.mockReset()
  mocks.openDelegateSessionPreview.mockClear()
  useUIStore.setState({
    sessions: [
      { sessionFile: '/sessions/parent.jsonl', title: '修复 bug 的对话' } as never,
    ],
  } as never)
})

describe('DelegateRosterPanel', () => {
  it('空态显示提示', async () => {
    mockRoster([])
    render(<DelegateRosterPanel onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText(/没有子代理|No sub-agents/)).toBeInTheDocument())
  })

  it('花名册显示成员名、任务、归属会话与状态', async () => {
    mockRoster([entry({ runId: 'del_aaa_xq2j' })])
    render(<DelegateRosterPanel onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText('researcher·xq2j')).toBeInTheDocument())
    expect(screen.getByText(/看代码/)).toBeInTheDocument()
    expect(screen.getByText(/修复 bug 的对话/)).toBeInTheDocument()
    expect(screen.getByText(/bash/)).toBeInTheDocument()
  })

  it('点击成员打开子代理会话预览（已完成默认隐藏，需先全部显示）', async () => {
    mockRoster([entry({ runId: 'del_1', state: 'completed' })])
    const onClose = vi.fn()
    render(<DelegateRosterPanel onClose={onClose} />)
    // 已完成直接隐藏：先看到隐藏提示
    await waitFor(() => expect(screen.getByText(/已隐藏|hidden/)).toBeInTheDocument())
    fireEvent.click(screen.getByText(/^全部显示$|^Show all$/))
    await waitFor(() => expect(screen.getByText(/看代码/)).toBeInTheDocument())
    fireEvent.click(screen.getByText(/看代码/))
    await waitFor(() => expect(mocks.openDelegateSessionPreview).toHaveBeenCalledTimes(1))
    expect(mocks.openDelegateSessionPreview.mock.calls[0][0]).toMatchObject({ runId: 'del_1' })
    expect(onClose).toHaveBeenCalled()
  })

  it('已完成默认隐藏，「全部显示」恢复后可再隐藏', async () => {
    mockRoster([entry({ runId: 'del_1', state: 'completed', activity: undefined })])
    render(<DelegateRosterPanel onClose={() => {}} />)
    // 默认直接隐藏
    await waitFor(() => expect(screen.getByText(/已隐藏|hidden/)).toBeInTheDocument())
    expect(screen.queryByText(/看代码/)).toBeNull()
    // 全部显示后可见
    fireEvent.click(screen.getByText(/^全部显示$|^Show all$/))
    await waitFor(() => expect(screen.getByText(/看代码/)).toBeInTheDocument())
    // 再隐藏单个
    fireEvent.click(screen.getByText(/^隐藏$|^Hide$/))
    await waitFor(() => expect(screen.queryByText(/看代码/)).toBeNull())
    expect(screen.getByText(/已隐藏|hidden/)).toBeInTheDocument()
    fireEvent.click(screen.getByText(/^全部显示$|^Show all$/))
    await waitFor(() => expect(screen.getByText(/看代码/)).toBeInTheDocument())
  })

  it('在跑的成员没有隐藏按钮', async () => {
    mockRoster([entry({ runId: 'del_1' })])
    render(<DelegateRosterPanel onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText(/看代码/)).toBeInTheDocument())
    expect(screen.queryByText(/^隐藏$|^Hide$/)).toBeNull()
  })

  it('打开面板后已结束的成员被标记为已读', async () => {
    mockRoster([entry({ runId: 'del_read', state: 'completed' })])
    render(<DelegateRosterPanel onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText(/看代码/)).toBeInTheDocument())
    const seen = JSON.parse(localStorage.getItem('pi-desktop:delegate-seen:v1') ?? '[]')
    expect(seen).toContain('del_read')
  })
})

describe('useDelegateRosterCounts', () => {
  it('running 与 unseen 分别计数', async () => {
    mockRoster([
      entry({ runId: 'del_run1' }),
      entry({ runId: 'del_run2' }),
      entry({ runId: 'del_done', state: 'completed', activity: undefined }),
    ])
    const { result } = renderHook(() => useDelegateRosterCounts())
    await waitFor(() => expect(result.current.running).toBe(2))
    expect(result.current.unseen).toBe(1)
    // 标记已读后 unseen 归零
    act(() => {
      localStorage.setItem('pi-desktop:delegate-seen:v1', JSON.stringify(['del_done']))
    })
  })
})
