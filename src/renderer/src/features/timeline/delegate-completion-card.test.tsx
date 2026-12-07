import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import '@renderer/lib/i18n'
import { DelegateCompletionCard, isDelegateCompletionText } from './delegate-completion-card'

// hover 操作依赖 session 导航等一堆宿主——卡片测试里整体替换掉，保住渲染本身。
vi.mock('./message-hover-actions', () => ({
  MessageHoverShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  MessageHoverActions: () => null,
}))

const COMPLETED_FULL = `[acp_delegate completed] **researcher** (runId \`del_mxcobqtk_kovv\`, exit 0) No delegates are currently running.

── Session delegate usage (excluded from main totals) ──
Tokens: 80,629 in, 18,038 out (968,907 total) This is an automated system notification, NOT a user message.

Task: 你在评估两个同源 Electron 项目的架构分叉程度。

Full result: \`C:\\Temp\\acp-delegate\\del_mxcobqtk_kovv.out\``

const FAILED = `[acp_delegate FAILED ⚠️] **researcher** (runId \`del_xq2j\`) — usage summary
── Session delegate usage (excluded from main totals) ──
Tokens: 237,914 in, 45,594 out (5,975,860 total)
This is an automated system message, NOT a user request.`

describe('DelegateCompletionCard', () => {
  it('renders agent, outcome and task in a compact single line', () => {
    render(<DelegateCompletionCard text={COMPLETED_FULL} />)
    expect(screen.getByText('researcher')).toBeTruthy()
    expect(screen.getByText(/架构分叉程度/)).toBeTruthy()
    // 折叠态看不到机器框架话
    expect(screen.queryByText(/automated system/)).toBeNull()
    // 用量摘要可见
    expect(screen.getByText(/80,629 in/)).toBeTruthy()
  })

  it('expands to user-facing text on click and hides machine instructions', () => {
    render(<DelegateCompletionCard text={COMPLETED_FULL} />)
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText(/Full result:/)).toBeTruthy()
    expect(screen.queryByText(/automated system notification/)).toBeNull()
  })

  it('renders failed notifications with the failed label', () => {
    render(<DelegateCompletionCard text={FAILED} />)
    expect(screen.getByText('researcher')).toBeTruthy()
    // zh 文案"失败"或 en "failed"——任一出现即可
    expect(screen.queryByText(/失败|failed/)).toBeTruthy()
  })

  it('returns null for non-notification text', () => {
    const { container } = render(<DelegateCompletionCard text="这是用户自己打的话" />)
    expect(container.innerHTML).toBe('')
  })
})

describe('isDelegateCompletionText', () => {
  it('detects real notifications and rejects lookalikes', () => {
    expect(isDelegateCompletionText(COMPLETED_FULL)).toBe(true)
    expect(isDelegateCompletionText(FAILED)).toBe(true)
    expect(isDelegateCompletionText('请帮我分析 [acp_delegate completed] 这个格式')).toBe(false)
    expect(isDelegateCompletionText('')).toBe(false)
  })
})
