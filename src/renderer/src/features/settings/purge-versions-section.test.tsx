import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PurgeRestoreResult, PurgeVersionState } from '@shared/purge-versions'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(method: string, request: unknown) => Promise<unknown>>(),
}))

vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: mocks.invoke } }))
// 只验交互与 IPC 契约，i18n 直接回 key
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('sonner', () => ({ toast: { message: vi.fn(), error: vi.fn() } }))

import { PurgeVersionsSection } from './purge-versions-section'

function versionsState(patch: Partial<PurgeVersionState> = {}): PurgeVersionState {
  return {
    dir: 'C:/agent/purge/versions',
    currentId: 'cccccccc',
    currentChars: 120,
    personaFile: 'C:/agent/purge/persona.md',
    personaExists: true,
    versions: [
      {
        id: 'aaaaaaaa',
        file: 'C:/agent/purge/versions/aaaaaaaa.md',
        chars: 100,
        note: '改紧了拒答边界',
        createdAt: '2026-12-01T08:30:00.000Z',
        personaFile: 'C:/agent/purge/persona.md',
        isCurrent: false,
      },
      {
        id: 'cccccccc',
        file: 'C:/agent/purge/versions/cccccccc.md',
        chars: 120,
        note: '',
        createdAt: '2026-12-02T09:00:00.000Z',
        personaFile: 'C:/agent/purge/persona.md',
        isCurrent: true,
      },
    ],
    ...patch,
  }
}

const SNAPSHOT_TEXT = '第一行\n第二行\n第三行\n'
const CURRENT_TEXT = '第一行\n第二行改过\n第三行\n'

describe('PurgeVersionsSection', () => {
  beforeEach(() => {
    mocks.invoke.mockReset()
  })

  it('挂载即拉快照列表：显示 id、说明、当前标记，无说明回落到占位文案', async () => {
    mocks.invoke.mockImplementation(async (method) => {
      if (method === 'purge.listVersions') return versionsState()
      throw new Error(`unexpected ${method}`)
    })
    render(<PurgeVersionsSection />)

    expect(await screen.findByText('aaaaaaaa')).toBeInTheDocument()
    expect(screen.getByText('改紧了拒答边界')).toBeInTheDocument()
    expect(screen.getByText('settings:purge.versionCurrent')).toBeInTheDocument()
    expect(screen.getByText('settings:purge.versionNoNote')).toBeInTheDocument()
  })

  it('保存快照：带上说明调 purge.saveVersion，成功后清空输入并回填新列表', async () => {
    const user = userEvent.setup()
    mocks.invoke.mockImplementation(async (method) => {
      if (method === 'purge.listVersions') return versionsState({ versions: [] })
      if (method === 'purge.saveVersion') return versionsState()
      throw new Error(`unexpected ${method}`)
    })
    render(<PurgeVersionsSection />)
    await screen.findByText('settings:purge.versionEmpty')

    await user.type(screen.getByPlaceholderText('settings:purge.versionNotePlaceholder'), '新写法')
    await user.click(screen.getByRole('button', { name: 'settings:purge.versionSave' }))

    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('purge.saveVersion', { note: '新写法' }))
    await waitFor(() => expect(screen.getByText('aaaaaaaa')).toBeInTheDocument())
    expect(screen.getByPlaceholderText('settings:purge.versionNotePlaceholder')).toHaveValue('')
  })

  it('对比当前：取快照正文与当前正文，渲染行级差异', async () => {
    const user = userEvent.setup()
    mocks.invoke.mockImplementation(async (method) => {
      if (method === 'purge.listVersions') return versionsState()
      if (method === 'purge.readVersions') return { aaaaaaaa: SNAPSHOT_TEXT }
      if (method === 'purge.readPersona') return { file: 'C:/agent/purge/persona.md', text: CURRENT_TEXT, exists: true }
      throw new Error(`unexpected ${method}`)
    })
    render(<PurgeVersionsSection />)

    await screen.findByText('aaaaaaaa')
    await user.click(document.querySelector('[data-purge-version-diff="aaaaaaaa"]') as HTMLElement)

    const view = await screen.findByText('settings:purge.versionDiffClose')
    expect(view).toBeInTheDocument()
    // 改过的那一行应同时出现在删除与新增里（before=快照，after=当前）
    expect(screen.getByText('第二行')).toBeInTheDocument()
    expect(screen.getByText('第二行改过')).toBeInTheDocument()
  })

  it('回切要点两次：第一次只变确认态，第二次才真的写回', async () => {
    const user = userEvent.setup()
    const restored: PurgeRestoreResult = {
      state: versionsState({
        currentId: 'aaaaaaaa',
        versions: versionsState().versions.map((v) => ({ ...v, isCurrent: v.id === 'aaaaaaaa' })),
      }),
      autoSavedId: 'bbbbbbbb',
      targetId: 'aaaaaaaa',
    }
    mocks.invoke.mockImplementation(async (method) => {
      if (method === 'purge.listVersions') return versionsState()
      if (method === 'purge.restoreVersion') return restored
      throw new Error(`unexpected ${method}`)
    })
    const onRestored = vi.fn()
    render(<PurgeVersionsSection onRestored={onRestored} />)

    const restoreBtn = (await screen.findByText('aaaaaaaa')) && (document.querySelector('[data-purge-version-restore="aaaaaaaa"]') as HTMLElement)
    expect(restoreBtn).toBeTruthy()
    await user.click(restoreBtn)
    expect(mocks.invoke).not.toHaveBeenCalledWith('purge.restoreVersion', expect.anything())
    expect(restoreBtn.textContent).toBe('settings:purge.versionRestoreConfirm')

    await user.click(restoreBtn)
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('purge.restoreVersion', { id: 'aaaaaaaa' }))
    expect(onRestored).toHaveBeenCalled()
  })

  it('当前版本不能回切（按钮禁用），避免无意义覆盖', async () => {
    mocks.invoke.mockImplementation(async (method) => {
      if (method === 'purge.listVersions') return versionsState()
      throw new Error(`unexpected ${method}`)
    })
    render(<PurgeVersionsSection />)
    await screen.findByText('cccccccc')
    const current = document.querySelector('[data-purge-version-restore="cccccccc"]') as HTMLElement
    const older = document.querySelector('[data-purge-version-restore="aaaaaaaa"]') as HTMLElement
    expect(current).toBeDisabled()
    expect(older).not.toBeDisabled()
  })

  it('人设不存在时保存按钮禁用', async () => {
    mocks.invoke.mockImplementation(async (method) => {
      if (method === 'purge.listVersions') return versionsState({ personaExists: false, versions: [] })
      throw new Error(`unexpected ${method}`)
    })
    render(<PurgeVersionsSection />)
    expect(await screen.findByRole('button', { name: 'settings:purge.versionSave' })).toBeDisabled()
  })
})
