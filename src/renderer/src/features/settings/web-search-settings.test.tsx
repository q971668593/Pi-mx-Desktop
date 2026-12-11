import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(channel: string, request: unknown) => Promise<unknown>>(),
}))

vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: mocks.invoke } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('sonner', () => ({ toast: { message: vi.fn(), error: vi.fn() } }))

import { WebSearchSettings } from './web-search-settings'

type StatusPayload = {
  settings: { enabled: boolean; freeEngineOrder: string[]; cacheEnabled: boolean; defaultCount: number }
  order: string[]
  engines: { id: string; needsKey: boolean; hasKey: boolean }[]
}

function status(patch: Partial<StatusPayload> = {}): StatusPayload {
  return {
    settings: { enabled: true, freeEngineOrder: ['bing', 'duckduckgo', 'searxng'], cacheEnabled: true, defaultCount: 5 },
    order: ['bing', 'duckduckgo', 'searxng'],
    engines: [
      { id: 'deepseek', needsKey: true, hasKey: false },
      { id: 'exa', needsKey: true, hasKey: false },
      { id: 'tavily', needsKey: true, hasKey: false },
      { id: 'brave', needsKey: true, hasKey: false },
      { id: 'bing', needsKey: false, hasKey: false },
      { id: 'duckduckgo', needsKey: false, hasKey: false },
      { id: 'searxng', needsKey: false, hasKey: false },
    ],
    ...patch,
  }
}

describe('WebSearchSettings', () => {
  beforeEach(() => {
    mocks.invoke.mockReset()
    mocks.invoke.mockImplementation(async (channel) => {
      if (channel === 'webSearch.status') return status()
      if (channel === 'webSearch.settings.set') return { ok: true }
      if (channel === 'webSearch.test') return { ok: true, ms: 320, count: 5, sample: [{ title: 'T', url: 'https://example.com' }], attempts: [] }
      throw new Error(`unexpected ${channel}`)
    })
  })

  it('加载状态并渲染免费引擎顺序与付费引擎区', async () => {
    render(<WebSearchSettings />)
    // 免费引擎与付费引擎名称都出现在页面上
    await screen.findByText('settings:webSearch.engineNames.bing')
    expect(screen.getByText('settings:webSearch.engineNames.duckduckgo')).toBeInTheDocument()
    expect(screen.getByText('settings:webSearch.engineNames.searxng')).toBeInTheDocument()
    expect(screen.getByText('settings:webSearch.engineNames.deepseek')).toBeInTheDocument()
  })

  it('开关切换写 webSearch.settings.set', async () => {
    render(<WebSearchSettings />)
    const toggle = await screen.findByRole('checkbox', { name: 'settings:webSearch.enabled' })
    await waitFor(() => expect(toggle).toBeChecked())
    await userEvent.click(toggle)
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('webSearch.settings.set', expect.objectContaining({ enabled: false })),
    )
  })

  it('引擎测试按钮调用 webSearch.test 并展示结果', async () => {
    render(<WebSearchSettings />)
    await screen.findByText('settings:webSearch.engineNames.bing')
    const testButtons = screen.getAllByRole('button', { name: 'settings:webSearch.testEngine' })
    await userEvent.click(testButtons[0])
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('webSearch.test', expect.objectContaining({ engine: expect.any(String) })),
    )
    // i18n mock 不做插值，毫秒数不会渲染出来；断言成功徽标出现即可
    await screen.findByText('settings:webSearch.testOk')
  })

  it('关闭状态下 enabled 为 false 时开关未选中', async () => {
    mocks.invoke.mockImplementation(async (channel) => {
      if (channel === 'webSearch.status') return status({ settings: { enabled: false, freeEngineOrder: ['bing'], cacheEnabled: true, defaultCount: 5 } })
      throw new Error(`unexpected ${channel}`)
    })
    render(<WebSearchSettings />)
    const toggle = await screen.findByRole('checkbox', { name: 'settings:webSearch.enabled' })
    await waitFor(() => expect(toggle).not.toBeChecked())
  })
})
