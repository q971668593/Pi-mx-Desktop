import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: vi.fn(async () => ({})) } }))
vi.mock('./terminal-pane', () => ({ disposeTerminalInstance: vi.fn() }))

import { ipcClient } from '@renderer/lib/ipc-client'
import { terminalActions, useTerminalStore, type TerminalPaneState } from './terminal-store'
import { closeWorkspaceTerminals } from './close-workspace-terminals'

const pane = (id: string, exited?: number): TerminalPaneState =>
  ({ ptyId: id, profile: { id: 'bash', name: 'bash', path: '/bin/bash', args: [], kind: 'bash' }, ...(exited === undefined ? {} : { exited }) }) as TerminalPaneState

const invoke = () => vi.mocked(ipcClient.invoke)

describe('closeWorkspaceTerminals', () => {
  beforeEach(() => {
    useTerminalStore.setState({ open: true, tabs: [], activeTab: null, activeByWorkspace: {} })
    invoke().mockClear()
  })

  it('只关命中项目的 tab：清实例 + 只杀活着的 pty', async () => {
    terminalActions.addTab(pane('a1'), 'E:\\proj\\A', 'E:\\proj\\A')
    terminalActions.splitTab(useTerminalStore.getState().tabs[0].id, pane('a2', 0))
    terminalActions.addTab(pane('b1'), 'E:\\proj\\B', 'E:\\proj\\B')

    const closed = await closeWorkspaceTerminals(['E:/proj/A'])

    expect(closed).toBe(2)
    expect(useTerminalStore.getState().tabs.map((t) => t.panes.map((p) => p.ptyId))).toEqual([['b1']])
    // a1 活着被 kill，a2 已退出只清不杀
    expect(invoke()).toHaveBeenCalledTimes(1)
    expect(invoke()).toHaveBeenCalledWith('terminal.kill', { id: 'a1' })
  })

  it('空路径或不命中时什么都不做', async () => {
    terminalActions.addTab(pane('b1'), 'E:\\proj\\B', 'E:\\proj\\B')
    expect(await closeWorkspaceTerminals([])).toBe(0)
    expect(await closeWorkspaceTerminals(['E:/proj/ZZZ'])).toBe(0)
    expect(useTerminalStore.getState().tabs).toHaveLength(1)
    expect(invoke()).not.toHaveBeenCalled()
  })

  it('cwd 落在项目目录下也算命中（workspace 未记录时）', async () => {
    terminalActions.addTab(pane('c1'), 'E:\\proj\\C\\sub\\dir', undefined)
    const closed = await closeWorkspaceTerminals(['E:/proj/C'])
    expect(closed).toBe(1)
    expect(useTerminalStore.getState().tabs).toHaveLength(0)
  })
})
