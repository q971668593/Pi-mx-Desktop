import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@renderer/lib/i18n'
import { SnapshotCompareOverlay } from './snapshot-compare-overlay'
import { useUIStore } from '@renderer/stores/ui-store'
import { ipcClient } from '@renderer/lib/ipc-client'

vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: vi.fn(async () => ({})) } }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

const invoke = vi.mocked(ipcClient.invoke)

const cp1 = {
  id: 'cp1',
  sessionId: 's1',
  trigger: 'turn_end',
  turnIndex: 1,
  branch: 'main',
  timestamp: 1000,
  worktreeTreeSha: 'aaaa1111',
}
const cp2 = {
  id: 'cp2',
  sessionId: 's1',
  trigger: 'turn_end',
  turnIndex: 2,
  branch: 'main',
  timestamp: 2000,
  worktreeTreeSha: 'bbbb2222',
}
const cp3 = {
  id: 'cp3',
  sessionId: 's1',
  trigger: 'turn_end',
  turnIndex: 3,
  branch: 'main',
  timestamp: 3000,
  worktreeTreeSha: 'cccc3333',
}

const diffEntries = [
  { path: 'src/app.ts', status: 'modified' as const },
  { path: 'new.ts', status: 'added' as const },
  { path: 'gone.ts', status: 'deleted' as const },
]

/** 按通道+参数路由的 IPC mock：检查点 → diff → 读文件 → 恢复。 */
function wireIpc({
  checkpoints = [cp1, cp2, cp3],
  entries = diffEntries,
  readFile,
  restore,
}: {
  checkpoints?: unknown[]
  entries?: typeof diffEntries
  readFile?: (args: Record<string, unknown>) => unknown
  restore?: () => unknown
} = {}) {
  invoke.mockImplementation(async (channel: string, req?: Record<string, unknown>) => {
    if (channel === 'rewind.checkpoints') return { checkpoints }
    if (channel === 'snapshot.diff') return { ok: true, entries }
    if (channel === 'snapshot.readFile') {
      if (readFile) return readFile(req || {})
      return { ok: true, path: req?.path, content: `content-of-${req?.path}-at-${String(req?.treeSha).slice(0, 4)}`, truncated: false }
    }
    if (channel === 'snapshot.restoreFile') return restore ? restore() : { ok: true, path: req?.path }
    return {}
  })
}

beforeEach(async () => {
  await i18n.changeLanguage('zh')
  useUIStore.setState({
    currentWorkspace: '/tmp/proj',
    historySessionFile: '/tmp/proj/session.jsonl',
  })
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('SnapshotCompareOverlay checkpoint loading', () => {
  it('loads checkpoints on open and preselects the last two chronologically', async () => {
    wireIpc()
    render(<SnapshotCompareOverlay open={true} onClose={() => {}} />)

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('rewind.checkpoints', { sessionFile: '/tmp/proj/session.jsonl' })
    })
    // 默认选中 cp2 → cp3（时间序最后两个），diff 请求应带对应 tree SHA
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('snapshot.diff', {
        beforeSha: 'bbbb2222',
        afterSha: 'cccc3333',
      })
    })
  })

  it('shows empty-state hint when no checkpoints exist', async () => {
    wireIpc({ checkpoints: [] })
    render(<SnapshotCompareOverlay open={true} onClose={() => {}} />)
    expect(await screen.findByText(/还没有检查点/)).toBeTruthy()
    expect(invoke).not.toHaveBeenCalledWith('snapshot.diff', expect.anything())
  })

  it('renders nothing when closed', () => {
    wireIpc()
    const { container } = render(<SnapshotCompareOverlay open={false} onClose={() => {}} />)
    expect(container.innerHTML).toBe('')
  })
})

describe('SnapshotCompareOverlay diff interaction', () => {
  it('lists files with status badges and loads content diff on click', async () => {
    wireIpc()
    const { container } = render(<SnapshotCompareOverlay open={true} onClose={() => {}} />)

    const fileButton = await screen.findByText('src/app.ts')
    fireEvent.click(fileButton)

    await waitFor(() => {
      // modified 文件两侧都读
      expect(invoke).toHaveBeenCalledWith('snapshot.readFile', { treeSha: 'bbbb2222', path: 'src/app.ts' })
      expect(invoke).toHaveBeenCalledWith('snapshot.readFile', { treeSha: 'cccc3333', path: 'src/app.ts' })
    })
    // diff 行渲染出来（词级高亮会把行拆成多个 span，按容器文本断言）
    await waitFor(() => {
      expect(container.textContent).toContain('content-of-src/app.ts-at-bbbb')
    })
  })

  it('reads only the after side for added files', async () => {
    wireIpc()
    render(<SnapshotCompareOverlay open={true} onClose={() => {}} />)

    fireEvent.click(await screen.findByText('new.ts'))

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('snapshot.readFile', { treeSha: 'cccc3333', path: 'new.ts' })
    })
    expect(invoke).not.toHaveBeenCalledWith('snapshot.readFile', { treeSha: 'bbbb2222', path: 'new.ts' })
  })

  it('shows no-diff empty state when entries are empty', async () => {
    wireIpc({ entries: [] })
    render(<SnapshotCompareOverlay open={true} onClose={() => {}} />)
    expect(await screen.findByText('两个快照之间没有文件差异')).toBeTruthy()
  })
})

describe('SnapshotCompareOverlay restore flow', () => {
  it('restore requires a confirm click and then invokes restoreFile with before tree', async () => {
    wireIpc()
    const { toast } = await import('sonner')
    render(<SnapshotCompareOverlay open={true} onClose={() => {}} />)

    fireEvent.click(await screen.findByText('gone.ts'))
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('snapshot.readFile', { treeSha: 'bbbb2222', path: 'gone.ts' })
    })

    // 第一次点击只是进入确认态，不应真正恢复
    fireEvent.click(screen.getByText('恢复到基准状态'))
    expect(invoke).not.toHaveBeenCalledWith('snapshot.restoreFile', expect.anything())

    fireEvent.click(screen.getByText('确认覆盖工作区？'))
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('snapshot.restoreFile', { treeSha: 'bbbb2222', path: 'gone.ts' })
    })
    await waitFor(() => {
      expect(vi.mocked(toast.success)).toHaveBeenCalled()
    })
  })

  it('does not offer restore for added files (nothing to revert to)', async () => {
    wireIpc()
    render(<SnapshotCompareOverlay open={true} onClose={() => {}} />)

    fireEvent.click(await screen.findByText('new.ts'))
    await screen.findByText(/content-of-new\.ts/)
    expect(screen.queryByText('恢复到基准状态')).toBeNull()
  })
})

describe('SnapshotCompareOverlay close behaviour', () => {
  it('closes on Escape', async () => {
    wireIpc()
    const onClose = vi.fn()
    render(<SnapshotCompareOverlay open={true} onClose={onClose} />)
    await screen.findByText('检查点快照对比')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('closes when clicking the backdrop but not the panel', async () => {
    wireIpc()
    const onClose = vi.fn()
    const { container } = render(<SnapshotCompareOverlay open={true} onClose={onClose} />)
    await screen.findByText('检查点快照对比')
    const backdrop = container.querySelector('.overlay-backdrop')!
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalled()
  })
})

describe('SnapshotCompareOverlay error states', () => {
  it('shows error text when diff loading fails', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'rewind.checkpoints') return { checkpoints: [cp1, cp2] }
      if (channel === 'snapshot.diff') return { ok: false, error: '无法读取基准快照 tree（bbbb2222）' }
      return {}
    })
    render(<SnapshotCompareOverlay open={true} onClose={() => {}} />)
    expect(await screen.findByText(/无法读取基准快照/)).toBeTruthy()
  })

  it('shows error text when file read fails', async () => {
    wireIpc({
      readFile: () => ({ ok: false, error: '文件不存在于该快照' }),
    })
    render(<SnapshotCompareOverlay open={true} onClose={() => {}} />)
    fireEvent.click(await screen.findByText('src/app.ts'))
    expect(await screen.findByText(/文件不存在于该快照/)).toBeTruthy()
  })

  it('stale file responses are discarded after switching selection', async () => {
    let resolveFirst: ((v: unknown) => void) | null = null
    invoke.mockImplementation(async (channel: string, req?: Record<string, unknown>) => {
      if (channel === 'rewind.checkpoints') return { checkpoints: [cp1, cp2, cp3] }
      if (channel === 'snapshot.diff') return { ok: true, entries: diffEntries }
      if (channel === 'snapshot.readFile') {
        if (req?.path === 'src/app.ts' && req?.treeSha === 'bbbb2222') {
          // 挂起第一边的读取，模拟慢响应
          return await new Promise((resolve) => {
            resolveFirst = resolve
          })
        }
        return { ok: true, path: req?.path, content: `fast-${req?.treeSha}-${req?.path}`, truncated: false }
      }
      return {}
    })
    render(<SnapshotCompareOverlay open={true} onClose={() => {}} />)
    fireEvent.click(await screen.findByText('src/app.ts'))
    // 立刻切到另一个文件（使第一组读取过期）
    fireEvent.click(await screen.findByText('gone.ts'))
    // 慢响应迟来
    await act(async () => {
      resolveFirst?.({ ok: true, path: 'src/app.ts', content: 'stale-content', truncated: false })
    })
    // 界面不应出现过期内容
    expect(screen.queryByText(/stale-content/)).toBeNull()
  })
})
