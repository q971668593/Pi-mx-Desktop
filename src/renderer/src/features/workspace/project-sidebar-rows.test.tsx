import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useUIStore } from '@renderer/stores/ui-store'
import i18n from '@renderer/lib/i18n'
import { ProjectSessionTree } from './project-sidebar-rows'
import { reloadPinnedSessions } from './pinned-sessions'

// The assertions below use the English copy; the app ships Chinese by default.
beforeAll(async () => {
  if (i18n.language !== 'en') await i18n.changeLanguage('en')
})

/** Collapsed subagent children stay mounted for the height transition but are hidden from AT and focus. */
function expectCollapsedChild(text: string): void {
  const element = screen.queryByText(text)
  if (element) expect(element.closest('[aria-hidden="true"][inert]')).not.toBeNull()
}


const mocks = vi.hoisted(() => ({
  collectActiveSubagentSessionChildren: vi.fn(),
  openSubagentSessionPreview: vi.fn(),
}))

vi.mock('@renderer/lib/subagent-session-navigation', () => ({
  openSubagentSessionPreview: mocks.openSubagentSessionPreview,
}))

vi.mock('@renderer/lib/subagent-session-activity', () => {
  // Mirrors the real selector's contract: same array instance for the same timeline.
  let lastItems: unknown = null
  let lastChildren: unknown = null
  return {
    collectActiveSubagentSessionChildren: mocks.collectActiveSubagentSessionChildren,
    selectActiveSubagentSessionChildren: (items: unknown) => {
      if (items !== lastItems) {
        lastItems = items
        lastChildren = mocks.collectActiveSubagentSessionChildren(items)
      }
      return lastChildren
    },
  }
})

vi.mock('@renderer/features/timeline/tool-card-registry', () => ({
  useToolCardCatalogReady: () => true,
}))

describe('ProjectSessionTree subagent rows', () => {
  beforeEach(() => {
    mocks.collectActiveSubagentSessionChildren.mockReset()
    mocks.collectActiveSubagentSessionChildren.mockReturnValue([])
    mocks.openSubagentSessionPreview.mockReset()
    mocks.openSubagentSessionPreview.mockResolvedValue(undefined)
    useUIStore.setState({
      currentWorkspace: '/workspace',
      currentSessionId: 'child-session',
      historySessionFile: '/sessions/parent/run-1/session.jsonl',
      timelineItems: [],
      sessionRuntimeRunning: {},
      subagentSessionGroup: {
        workspacePath: '/workspace',
        parentSessionId: 'parent-session',
        parentSessionFile: '/sessions/parent.jsonl',
        previewSessionFile: '/sessions/parent/run-1/session.jsonl',
        children: [
          {
            key: 'subagent-call-1:0',
            agent: 'scout',
            task: 'Inspect the project',
            state: 'running',
            sessionFile: '/sessions/parent/run-1/session.jsonl',
          },
        ],
      },
    })
  })

  it('nests persisted children under their parent and keeps them collapsed by default', () => {
    useUIStore.setState({ currentSessionId: 'parent-session', historySessionFile: '/sessions/parent.jsonl', subagentSessionGroup: null })
    const { container } = render(<ProjectSessionTree
      workspacePath="/workspace"
      projectSessions={[
        { sessionId: 'child', sessionFile: '/sessions/child.jsonl', parentSessionFile: '/sessions/parent.jsonl', title: 'Finished review', updatedAt: 2, modelId: '' },
        { sessionId: 'parent-session', sessionFile: '/sessions/parent.jsonl', title: 'Parent conversation', updatedAt: 1, modelId: '' },
      ]}
      loading={false} currentWorkspace="/workspace" currentSessionId="parent-session" onSessionContextMenu={vi.fn()}
    />)
    expectCollapsedChild('Finished review')
    const toggle = screen.getByRole('button', { name: 'Toggle subagents for Parent conversation' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveTextContent('1')
    fireEvent.click(toggle)
    expect(screen.getByText('Finished review')).toBeInTheDocument()
    expect(container.querySelectorAll('.sidebar-session-tree > [data-session-file]')).toHaveLength(1)
    fireEvent.click(toggle)
    expectCollapsedChild('Finished review')
  })

  it('lists forks flat with their source instead of nesting them like subagents', () => {
    useUIStore.setState({ historySessionFile: null, subagentSessionGroup: null })
    const onSessionContextMenu = vi.fn()
    render(<ProjectSessionTree
      workspacePath="/workspace" loading={false} currentWorkspace="/workspace" currentSessionId={null}
      onSessionContextMenu={onSessionContextMenu} projectSessions={[
        { sessionId: 'fork', sessionFile: '/sessions/fork.jsonl', forkedFromSessionFile: '/sessions/parent.jsonl', title: 'Retry idea', updatedAt: 2, modelId: '' },
        { sessionId: 'parent', sessionFile: '/sessions/parent.jsonl', title: 'Parent', updatedAt: 1, modelId: '' },
      ]}
    />)
    expect(screen.queryByRole('button', { name: 'Toggle subagents for Parent' })).not.toBeInTheDocument()
    expect(screen.getByText('Forked from: Parent')).toBeInTheDocument()
    expect(screen.getByLabelText('Forked conversation')).toBeInTheDocument()
    fireEvent.contextMenu(screen.getByText('Parent'))
    expect(onSessionContextMenu.mock.calls[0][1]).toMatchObject({
      sessionFile: '/sessions/parent.jsonl',
      forks: [{ sessionId: 'fork', sessionFile: '/sessions/fork.jsonl', title: 'Retry idea' }],
    })
  })

  it('preserves ancestors while searching persisted children and resets search-only expansion', () => {
    useUIStore.setState({ historySessionFile: null, subagentSessionGroup: null })
    const props = {
      workspacePath: '/workspace', loading: false, currentWorkspace: '/workspace', currentSessionId: null,
      onSessionContextMenu: vi.fn(), projectSessions: [
        { sessionId: 'parent', sessionFile: '/sessions/parent.jsonl', title: 'Parent', updatedAt: 1, modelId: '' },
        { sessionId: 'child', sessionFile: '/sessions/child.jsonl', parentSessionFile: '/sessions/parent.jsonl', title: 'Child', firstMessage: 'Find the needle', updatedAt: 2, modelId: '' },
        { sessionId: 'unrelated', title: 'Unrelated', updatedAt: 3, modelId: '' },
      ],
    }
    const { rerender } = render(<ProjectSessionTree {...props} searchQuery="needle" />)
    expect(screen.getByText('Parent')).toBeInTheDocument()
    expect(screen.getByText('Child')).toBeInTheDocument()
    expect(screen.queryByText('Unrelated')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Toggle subagents for Parent' })).toHaveAttribute('aria-expanded', 'true')
    rerender(<ProjectSessionTree {...props} searchQuery="" />)
    expectCollapsedChild('Child')
    expect(screen.getByText('Unrelated')).toBeInTheDocument()
  })

  it('reveals a selected nested child once without overriding manual collapse on refresh', async () => {
    useUIStore.setState({ historySessionFile: '/sessions/leaf.jsonl', subagentSessionGroup: null })
    const props = {
      workspacePath: '/workspace', loading: false, currentWorkspace: '/workspace', currentSessionId: 'leaf',
      onSessionContextMenu: vi.fn(), projectSessions: [
        { sessionId: 'parent', sessionFile: '/sessions/parent.jsonl', title: 'Parent', updatedAt: 1, modelId: '' },
        { sessionId: 'child', sessionFile: '/sessions/child.jsonl', parentSessionFile: '/sessions/parent.jsonl', title: 'Child', updatedAt: 2, modelId: '' },
        { sessionId: 'leaf', sessionFile: '/sessions/leaf.jsonl', parentSessionFile: '/sessions/child.jsonl', title: 'Leaf', updatedAt: 3, modelId: '' },
      ],
    }
    const { rerender } = render(<ProjectSessionTree {...props} />)
    expect(await screen.findByRole('button', { current: 'page' })).toHaveTextContent('Leaf')
    const toggle = screen.getByRole('button', { name: 'Toggle subagents for Parent' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(toggle)
    rerender(<ProjectSessionTree {...props} projectSessions={props.projectSessions.map(s => ({ ...s }))} />)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expectCollapsedChild('Leaf')
  })

  it('merges persisted and live children into a single expandable row', () => {
    const file = '/sessions/parent/run-1/session.jsonl'
    const { container } = render(<ProjectSessionTree workspacePath="/workspace" loading={false}
      currentWorkspace="/workspace" currentSessionId="child-session" onSessionContextMenu={vi.fn()}
      projectSessions={[
        { sessionId: 'parent-session', sessionFile: '/sessions/parent.jsonl', title: 'Parent', updatedAt: 1, modelId: '' },
        { sessionId: 'child-session', sessionFile: file, parentSessionFile: '/sessions/parent.jsonl', title: 'Recorded scout', updatedAt: 2, modelId: '' },
      ]}
    />)
    expect(screen.getByRole('button', { name: 'Toggle subagents for Parent' })).toHaveTextContent('1')
    expect(container.querySelectorAll(`[data-session-file="${file}"]`)).toHaveLength(1)
    expect(container.querySelectorAll('.sidebar-subagent-row')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: /^Recorded scout/ }))
    expect(mocks.openSubagentSessionPreview).toHaveBeenCalledWith(file)
  })

  it('keeps child-list controls valid for session paths containing spaces', () => {
    useUIStore.setState({ historySessionFile: null, subagentSessionGroup: null })
    render(<ProjectSessionTree workspacePath="/workspace" loading={false} currentWorkspace="/workspace" currentSessionId={null}
      onSessionContextMenu={vi.fn()} projectSessions={[
        { sessionId: 'parent', sessionFile: '/session folder/parent.jsonl', title: 'Parent', updatedAt: 1, modelId: '' },
        { sessionId: 'child', sessionFile: '/session folder/child.jsonl', parentSessionFile: '/session folder/parent.jsonl', title: 'Child', updatedAt: 2, modelId: '' },
      ]}
    />)
    const toggle = screen.getByRole('button', { name: 'Toggle subagents for Parent' })
    fireEvent.click(toggle)
    const id = toggle.getAttribute('aria-controls')!
    expect(id).not.toMatch(/\s/)
    expect(document.getElementById(id)).toContainElement(screen.getByText('Child'))
  })

  it('should_turn_the_current_parent_row_into_a_collapsible_menu_when_children_exist', () => {
    mocks.collectActiveSubagentSessionChildren.mockReturnValue([
      {
        key: 'subagent-call-1:0',
        agent: 'scout',
        task: 'Inspect the project',
        state: 'running',
      },
    ])
    useUIStore.setState({
      currentSessionId: 'parent-session',
      historySessionFile: '/sessions/parent.jsonl',
      subagentSessionGroup: null,
      timelineItems: [
        {
          id: 'tool-1',
          type: 'tool-call',
          toolName: 'subagent',
          toolPhase: 'update',
          timestamp: 1,
        },
      ],
    })

    render(
      <ProjectSessionTree
        workspacePath="/workspace"
        projectSessions={[
          {
            sessionId: 'parent-session',
            sessionFile: '/sessions/parent.jsonl',
            title: 'Parent conversation',
            updatedAt: 1,
            modelId: '',
          },
        ]}
        loading={false}
        currentWorkspace="/workspace"
        currentSessionId="parent-session"
        onSessionContextMenu={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', {
      name: 'Toggle subagents for Parent conversation',
    })).toHaveAttribute('aria-expanded', 'false')
  })

  it('should_show_only_running_children_and_keep_the_title_before_the_right_toggle', () => {
    mocks.collectActiveSubagentSessionChildren.mockReturnValue([
      {
        key: 'subagent-call-1:0',
        agent: 'scout',
        task: 'Inspect the project',
        state: 'running',
      },
    ])
    useUIStore.setState({
      currentSessionId: 'parent-session',
      historySessionFile: '/sessions/parent.jsonl',
      subagentSessionGroup: null,
      timelineItems: [
        {
          id: 'tool-1',
          type: 'tool-call',
          toolName: 'subagent',
          toolPhase: 'update',
          timestamp: 1,
        },
      ],
    })

    render(
      <ProjectSessionTree
        workspacePath="/workspace"
        projectSessions={[
          {
            sessionId: 'parent-session',
            sessionFile: '/sessions/parent.jsonl',
            title: 'Parent conversation',
            updatedAt: 1,
            modelId: '',
          },
        ]}
        loading={false}
        currentWorkspace="/workspace"
        currentSessionId="parent-session"
        onSessionContextMenu={vi.fn()}
      />,
    )

    const titleButton = screen.getByRole('button', { name: /^Parent conversation/ })
    const toggle = screen.getByRole('button', {
      name: 'Toggle subagents for Parent conversation',
    })
    expect(titleButton.parentElement?.firstElementChild).toBe(titleButton)

    fireEvent.click(toggle)
    expect(screen.getByText('scout')).toBeInTheDocument()
    expect(screen.queryByText('reviewer')).not.toBeInTheDocument()
  })

  it('should_reclaim_the_toggle_and_expansion_state_when_the_last_child_finishes', async () => {
    mocks.collectActiveSubagentSessionChildren.mockImplementation((items) =>
      items[0]?.toolPhase === 'end'
        ? []
        : [
            {
              key: 'subagent-call-1:0',
              agent: 'scout',
              task: 'Inspect the project',
              state: 'running',
            },
          ],
    )
    useUIStore.setState({
      currentSessionId: 'parent-session',
      historySessionFile: '/sessions/parent.jsonl',
      subagentSessionGroup: null,
      timelineItems: [
        {
          id: 'tool-1',
          type: 'tool-call',
          toolName: 'subagent',
          toolPhase: 'update',
          timestamp: 1,
        },
      ],
    })

    render(
      <ProjectSessionTree
        workspacePath="/workspace"
        projectSessions={[
          {
            sessionId: 'parent-session',
            sessionFile: '/sessions/parent.jsonl',
            title: 'Parent conversation',
            updatedAt: 1,
            modelId: '',
          },
        ]}
        loading={false}
        currentWorkspace="/workspace"
        currentSessionId="parent-session"
        onSessionContextMenu={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('button', {
      name: 'Toggle subagents for Parent conversation',
    }))

    act(() => {
      useUIStore.setState({
        timelineItems: [
          {
            id: 'tool-1',
            type: 'tool-call',
            toolName: 'subagent',
            toolPhase: 'end',
            timestamp: 1,
          },
        ],
      })
    })
    await waitFor(() => expect(screen.queryByRole('button', {
      name: 'Toggle subagents for Parent conversation',
    })).not.toBeInTheDocument())

    act(() => {
      useUIStore.setState({
        timelineItems: [
          {
            id: 'tool-2',
            type: 'tool-call',
            toolName: 'subagent',
            toolPhase: 'update',
            timestamp: 2,
          },
        ],
      })
    })

    expect(await screen.findByRole('button', {
      name: 'Toggle subagents for Parent conversation',
    })).toHaveAttribute('aria-expanded', 'false')
  })

  it('should_use_the_current_parent_timeline_instead_of_stale_retained_children', () => {
    useUIStore.setState({
      currentSessionId: 'parent-session',
      historySessionFile: '/sessions/parent.jsonl',
      timelineItems: [
        {
          id: 'tool-1',
          type: 'tool-call',
          toolName: 'subagent',
          toolPhase: 'end',
          timestamp: 1,
        },
      ],
    })

    render(
      <ProjectSessionTree
        workspacePath="/workspace"
        projectSessions={[
          {
            sessionId: 'parent-session',
            sessionFile: '/sessions/parent.jsonl',
            title: 'Parent conversation',
            updatedAt: 1,
            modelId: '',
          },
        ]}
        loading={false}
        currentWorkspace="/workspace"
        currentSessionId="parent-session"
        onSessionContextMenu={vi.fn()}
      />,
    )

    expect(screen.queryByRole('button', {
      name: 'Toggle subagents for Parent conversation',
    })).not.toBeInTheDocument()
  })

  it('should_expand_parent_and_select_child_when_subagent_preview_is_open', async () => {
    render(
      <ProjectSessionTree
        workspacePath="/workspace"
        projectSessions={[
          {
            sessionId: 'parent-session',
            sessionFile: '/sessions/parent.jsonl',
            title: 'Parent conversation',
            updatedAt: 1,
            modelId: '',
          },
        ]}
        loading={false}
        currentWorkspace="/workspace"
        currentSessionId="child-session"
        onSessionContextMenu={vi.fn()}
      />,
    )

    const toggle = await screen.findByRole('button', {
      name: 'Toggle subagents for Parent conversation',
    })
    await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'true'))

    const child = screen.getByRole('button', { name: 'Open scout subagent session' })
    expect(child).toHaveClass('nav-row-active')

    fireEvent.click(child)
    expect(mocks.openSubagentSessionPreview).toHaveBeenCalledWith(
      '/sessions/parent/run-1/session.jsonl',
    )
  })
})

describe('ProjectSessionTree ordering', () => {
  beforeEach(() => {
    mocks.collectActiveSubagentSessionChildren.mockReset()
    mocks.collectActiveSubagentSessionChildren.mockReturnValue([])
    useUIStore.setState({
      currentWorkspace: '/workspace',
      currentSessionId: null,
      historySessionFile: null,
      timelineItems: [],
      sessionRuntimeRunning: {},
      subagentSessionGroup: null,
    })
    localStorage.clear()
  })

  it('orders by the user send time and ignores the stored manual session order', () => {
    // 旧版本把会话拖拽顺序存在这里；现在项目内固定按时间排，这个键不能再起作用。
    localStorage.setItem('pi-desktop:session-order:/workspace', JSON.stringify([
      '/sessions/b.jsonl',
      '/sessions/a.jsonl',
    ]))
    const now = Date.now()
    const { container } = render(
      <ProjectSessionTree
        workspacePath="/workspace"
        projectSessions={[
          // 手动顺序把 b 排前面，但 a 的用户消息更新 → a 必须在上
          { sessionId: 'a', sessionFile: '/sessions/a.jsonl', title: 'Alpha', updatedAt: now - 60_000, lastUserMessageAt: now - 120_000, modelId: '' },
          { sessionId: 'b', sessionFile: '/sessions/b.jsonl', title: 'Beta', updatedAt: now - 600_000, lastUserMessageAt: now - 420_000, modelId: '' },
        ]}
        loading={false}
        currentWorkspace="/workspace"
        currentSessionId={null}
        onSessionContextMenu={vi.fn()}
      />,
    )

    const order = Array.from(container.querySelectorAll('[data-session-file]')).map((el) =>
      el.getAttribute('data-session-file'),
    )
    expect(order).toEqual(['/sessions/a.jsonl', '/sessions/b.jsonl'])
  })

  it('shows the user send time, not the moment the agent stopped writing', () => {
    const now = Date.now()
    render(
      <ProjectSessionTree
        workspacePath="/workspace"
        projectSessions={[
          {
            sessionId: 'a',
            sessionFile: '/sessions/a.jsonl',
            title: 'Alpha',
            // AI 一分钟前刚写完，但用户是 5 分钟前发的消息 → 显示 5 分钟
            updatedAt: now - 60_000,
            lastUserMessageAt: now - 300_000,
            modelId: '',
          },
        ]}
        loading={false}
        currentWorkspace="/workspace"
        currentSessionId={null}
        onSessionContextMenu={vi.fn()}
      />,
    )

    expect(screen.getByText('5 min')).toBeInTheDocument()
    expect(screen.queryByText('1 min')).toBeNull()
  })
})

describe('ProjectSessionTree pagination', () => {
  function sessions(count: number) {
    const now = Date.now()
    return Array.from({ length: count }, (_, i) => ({
      sessionId: `s${i}`,
      sessionFile: `/sessions/s${i}.jsonl`,
      title: `Session ${i}`,
      // i 越小越新：s0 最新
      updatedAt: now - i * 60_000,
      lastUserMessageAt: now - i * 60_000,
      modelId: '',
    }))
  }

  beforeEach(() => {
    // 上面 describe 的用例会往这个 mock 里塞 live children，串到分页用例就说不清了。
    mocks.collectActiveSubagentSessionChildren.mockReset()
    mocks.collectActiveSubagentSessionChildren.mockReturnValue([])
    mocks.openSubagentSessionPreview.mockReset()
    useUIStore.setState({
      currentWorkspace: '/workspace',
      currentSessionId: null,
      historySessionFile: null,
      timelineItems: [],
      sessionRuntimeRunning: {},
      subagentSessionGroup: null,
    })
    localStorage.clear()
  })

  afterEach(() => {
    localStorage.removeItem('pi-desktop:pinned-sessions:v1')
    reloadPinnedSessions()
  })

  function renderTree(projectSessions: ReturnType<typeof sessions>, extra: Record<string, unknown> = {}) {
    return render(
      <ProjectSessionTree
        workspacePath="/workspace"
        projectSessions={projectSessions}
        loading={false}
        currentWorkspace="/workspace"
        currentSessionId={null}
        onSessionContextMenu={vi.fn()}
        {...extra}
      />,
    )
  }

  it('shows only the newest 10 sessions by default with a show-more row', () => {
    const { container } = renderTree(sessions(15))
    const rows = container.querySelectorAll('.sidebar-session-tree > [data-session-file]')
    expect(rows).toHaveLength(10)
    // 最新的 s0 在，第 11 老的 s10 不在
    expect(screen.getByText('Session 0')).toBeInTheDocument()
    expect(screen.queryByText('Session 10')).not.toBeInTheDocument()
    expect(screen.getByText(/Show older conversations/)).toHaveTextContent('5 more')
  })

  it('reveals 10 more per click until everything is visible', () => {
    const { container } = renderTree(sessions(21))
    fireEvent.click(screen.getByText(/Show older conversations/))
    expect(container.querySelectorAll('.sidebar-session-tree > [data-session-file]')).toHaveLength(20)
    expect(screen.getByText(/Show older conversations/)).toHaveTextContent('1 more')
    fireEvent.click(screen.getByText(/Show older conversations/))
    expect(container.querySelectorAll('.sidebar-session-tree > [data-session-file]')).toHaveLength(21)
    expect(screen.queryByText(/Show older conversations/)).not.toBeInTheDocument()
  })

  it('pinned sessions always show and do not consume the page quota', () => {
    // 置顶的 s12 本来排在第 13 位（分页外）：置顶后必须出现，且 unpinned 仍占满 10 个名额。
    localStorage.setItem('pi-desktop:pinned-sessions:v1', JSON.stringify(['/sessions/s12.jsonl']))
    act(() => reloadPinnedSessions())
    const { container } = renderTree(sessions(15))
    // 1 个置顶 + 10 个 unpinned 名额
    expect(container.querySelectorAll('.sidebar-session-tree > [data-session-file]')).toHaveLength(11)
    expect(screen.getByText('Session 12')).toBeInTheDocument()
    expect(screen.getByText('Session 9')).toBeInTheDocument()
    expect(screen.queryByText('Session 10')).not.toBeInTheDocument()
    // 剩余未显示的 unpinned：15 - 1(置顶) - 10(名额) = 4
    expect(screen.getByText(/Show older conversations/)).toHaveTextContent('4 more')
    localStorage.removeItem('pi-desktop:pinned-sessions:v1')
    act(() => reloadPinnedSessions())
  })

  it('auto-expands the page when a selected session sits beyond the visible quota', () => {
    useUIStore.setState({ historySessionFile: '/sessions/s12.jsonl' })
    renderTree(sessions(15))
    // s12 是第 13 新的会话，被选中后分页必须扩到能看见它，不能开着却消失。
    expect(screen.getByText('Session 12')).toBeInTheDocument()
    expect(screen.queryByText(/Show older conversations/)).not.toBeInTheDocument()
    useUIStore.setState({ historySessionFile: null })
  })

  it('does not paginate while searching or filtering by status', () => {
    const all = sessions(15).map((s, i) => ({ ...s, title: i === 12 ? 'Needle target' : s.title }))
    const { container } = renderTree(all, { searchQuery: 'needle' })
    expect(container.querySelectorAll('.sidebar-session-tree > [data-session-file]')).toHaveLength(1)
    expect(screen.getByText('Needle target')).toBeInTheDocument()
    expect(screen.queryByText(/Show older conversations/)).not.toBeInTheDocument()
  })

  it('shows everything when there are 10 or fewer sessions', () => {
    const { container } = renderTree(sessions(10))
    expect(container.querySelectorAll('.sidebar-session-tree > [data-session-file]')).toHaveLength(10)
    expect(screen.queryByText(/Show older conversations/)).not.toBeInTheDocument()
  })
})
