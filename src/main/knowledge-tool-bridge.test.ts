import { beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('./ipc/registry', () => ({ invokeHandler: invoke }))

import { handleKnowledgeToolRequest } from './knowledge-tool-bridge'

function run(args: Record<string, unknown>, cwd = 'F:\\proj') {
  const posted: Record<string, unknown>[] = []
  return handleKnowledgeToolRequest({ callId: 'c1', args }, { cwd }, (m) => { posted.push(m) }).then(() => posted)
}

describe('knowledge tool bridge', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    invoke.mockResolvedValue({ ok: true })
  })

  it('saves with project scope and cwd projectRoot by default', async () => {
    const posted = await run({ action: 'save', folderName: 'WebP', body: '# t' })
    expect(invoke).toHaveBeenCalledWith('ipc:knowledge.save', expect.objectContaining({
      scope: 'project', projectRoot: 'F:\\proj', folderName: 'WebP', body: '# t', conflict: 'fail',
    }))
    expect(posted[0]).toMatchObject({ type: 'knowledge-tool-response', callId: 'c1' })
  })

  it('passes overwrite through as conflict and honors global scope', async () => {
    await run({ action: 'save', scope: 'global', folderName: 'x', body: 'b', tags: ['t'], summary: 's', overwrite: true })
    expect(invoke).toHaveBeenCalledWith('ipc:knowledge.save', expect.objectContaining({
      scope: 'global', conflict: 'overwrite', tags: ['t'], summary: 's',
    }))
  })

  it('lists without scopes filter and reads with folderName', async () => {
    await run({ action: 'list', query: 'webp' })
    expect(invoke).toHaveBeenCalledWith('ipc:knowledge.list', expect.objectContaining({
      projectRoot: 'F:\\proj', query: 'webp',
    }))
    await run({ action: 'read', scope: 'global', folderName: 'WebP' })
    expect(invoke).toHaveBeenCalledWith('ipc:knowledge.read', expect.objectContaining({ scope: 'global', folderName: 'WebP' }))
  })

  it('copies across libraries and archives', async () => {
    await run({ action: 'copy', scope: 'global', folderName: 'WebP', toScope: 'project' })
    expect(invoke).toHaveBeenCalledWith('ipc:knowledge.copy', expect.objectContaining({
      from: expect.objectContaining({ scope: 'global', folderName: 'WebP' }),
      toScope: 'project', toProjectRoot: 'F:\\proj',
    }))
    await run({ action: 'archive', folderName: 'WebP', archived: false })
    expect(invoke).toHaveBeenCalledWith('ipc:knowledge.archive', expect.objectContaining({ folderName: 'WebP', archived: false }))
  })

  it('rejects unknown actions and missing names without touching IPC', async () => {
    const posted = await run({ action: 'delete' })
    expect(invoke).not.toHaveBeenCalled()
    expect((posted[0] as any).result.isError).toBe(true)
    const posted2 = await run({ action: 'save', body: 'b' })
    expect(invoke).not.toHaveBeenCalled()
    expect((posted2[0] as any).result.isError).toBe(true)
  })

  it('marks failed handler results as errors', async () => {
    invoke.mockResolvedValue({ ok: false, error: 'already_exists' })
    const posted = await run({ action: 'save', folderName: 'x', body: 'b' })
    expect((posted[0] as any).result.isError).toBe(true)
  })
})
