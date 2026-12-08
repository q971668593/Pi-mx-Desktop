/**
 * T6 内容寻址快照的 IPC handler（G3 并排对比的 main 层支撑）。
 *
 * 事实源：pi-rewind 检查点 commit 的 `worktree-tree` SHA（refs/pi-checkpoints/*）。
 * 本组通道全部只读 git 对象库，唯一写操作是 restoreFile——把 blob 写回工作区
 * （不动 index/HEAD，用户可在 git-workspace 里再决定 stage/commit/revert）。
 *
 * cwd 解析顺序：显式传入 > 当前 worker cwd > 最近项目，与 rewind.checkpoints 同口径。
 */
import { registerHandlerWithSchema } from '../registry'
import {
  snapshotDiffSchema,
  snapshotReadFileSchema,
  snapshotRestoreFileSchema,
} from '../schemas'
import { configStore } from '../../config-store'
import { workerManager } from '../../worker-manager'
import { diffTrees, readFileAtTree, restoreFileFromTree } from '../../snapshot-tree'

function resolveCwd(explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim()
  return workerManager.cwd || configStore.get('currentProject') || ''
}

export function registerSnapshotHandlers(): void {
  registerHandlerWithSchema('ipc:snapshot.diff', snapshotDiffSchema, async (req) => {
    const cwd = resolveCwd(req.cwd as string | undefined)
    const beforeSha = String(req.beforeSha || '').trim()
    const afterSha = String(req.afterSha || '').trim()
    if (!cwd) return { ok: false, error: '未打开工作区' }
    if (!beforeSha || !afterSha) return { ok: false, error: '缺少对比的 tree SHA' }
    return diffTrees(cwd, beforeSha, afterSha)  // async——IPC 层不再冻结主线程
  })

  registerHandlerWithSchema('ipc:snapshot.readFile', snapshotReadFileSchema, async (req) => {
    const cwd = resolveCwd(req.cwd as string | undefined)
    const treeSha = String(req.treeSha || '').trim()
    const path = String(req.path || '').trim()
    if (!cwd) return { ok: false, error: '未打开工作区' }
    if (!treeSha || !path) return { ok: false, error: '缺少 tree SHA 或路径' }
    return readFileAtTree(cwd, treeSha, path)
  })

  registerHandlerWithSchema('ipc:snapshot.restoreFile', snapshotRestoreFileSchema, async (req) => {
    const cwd = resolveCwd(req.cwd as string | undefined)
    const treeSha = String(req.treeSha || '').trim()
    const path = String(req.path || '').trim()
    if (!cwd) return { ok: false, error: '未打开工作区' }
    if (!treeSha || !path) return { ok: false, error: '缺少 tree SHA 或路径' }
    return restoreFileFromTree(cwd, treeSha, path)
  })
}
