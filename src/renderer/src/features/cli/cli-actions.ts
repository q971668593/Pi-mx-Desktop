// 终端 CLI 对等命令的桌面端实现（移植自上游 pi-app v0.8.2 cli-actions.ts）。
// 第一期范围：/export、/import、/session、/copy。
// 每个命令都作用于主视图当前打开的会话。/share、/login、/reload、/changelog 留作第二期。
import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { SIDEBAR_RELOAD_EVENT } from '@renderer/lib/reload-current-session-data'

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, opts)

/** 当前打开会话；没有会话时提示并返回 null。 */
function currentSession(): { sessionFile: string; workspaceId?: string } | null {
  const s = useUIStore.getState()
  if (!s.historySessionFile) {
    toast.info(t('composer:cli.needSession'))
    return null
  }
  return { sessionFile: s.historySessionFile, workspaceId: s.currentWorkspace ?? undefined }
}

/** `/export`：导出当前会话为 HTML（默认）或 JSONL（/export jsonl）。 */
export async function exportSession(format: 'html' | 'jsonl'): Promise<void> {
  const target = currentSession()
  if (!target) return
  const res = await ipcClient.invoke('session.exportFile', { ...target, format }).catch((e: unknown) => ({ ok: false, error: String(e) }))
  if (res?.cancelled) return
  if (!res?.ok) {
    toast.error(t('composer:cli.exportFailed'), { description: res?.error })
    return
  }
  toast.success(t('composer:cli.exported'), {
    description: res.path,
    action: { label: t('composer:cli.showInFolder'), onClick: () => void ipcClient.invoke('shell.showItemInFolder', { path: res.path }) },
  })
}

/** `/import`：导入 JSONL 会话文件到当前项目，并直接打开导入后的会话。 */
export async function importSession(): Promise<void> {
  const target = currentSession()
  if (!target) return
  const res = await ipcClient.invoke('session.importFile', target).catch((e: unknown) => ({ ok: false, error: String(e) }))
  if (res?.cancelled) return
  if (!res?.ok || !res.sessionFile) {
    const reason =
      res?.error === 'IMPORT_NOT_SESSION'
        ? t('composer:cli.importNotSession')
        : res?.error === 'IMPORT_NOT_FOUND'
          ? t('composer:cli.importNotFound')
          : res?.error
    toast.error(t('composer:cli.importFailed'), { description: reason })
    return
  }
  window.dispatchEvent(new CustomEvent(SIDEBAR_RELOAD_EVENT))
  window.dispatchEvent(
    new CustomEvent('pi-desktop:open-session', { detail: { sessionFile: res.sessionFile, workspaceId: target.workspaceId } }),
  )
  toast.success(t('composer:cli.imported'))
}

/** `/session`：会话 id/路径/费用/轮数等统计信息（toast 展示，正式信息卡片留待第二期）。 */
export async function showSessionInfo(): Promise<void> {
  const target = currentSession()
  if (!target) return
  const res = await ipcClient.invoke('session.info', target).catch((e: unknown) => ({ ok: false, error: String(e) }))
  if (!res?.ok || !res.info) {
    toast.error(t('composer:cli.sessionInfoFailed'), { description: res?.error })
    return
  }
  const info = res.info as Record<string, unknown>
  const lines: string[] = []
  const push = (label: string, value: unknown) => {
    if (value !== null && value !== undefined && String(value) !== '') lines.push(`${label}: ${String(value)}`)
  }
  push(t('composer:cli.infoName'), info.name ?? info.sessionId)
  push(t('composer:cli.infoFile'), info.sessionFile ?? info.file)
  push(t('composer:cli.infoCwd'), info.cwd)
  push(t('composer:cli.infoModel'), info.model)
  push(t('composer:cli.infoThinking'), info.thinkingLevel)
  if (typeof info.tokens === 'number') push(t('composer:cli.infoTokens'), info.tokens)
  if (typeof info.cost === 'number') push(t('composer:cli.infoCost'), `$${info.cost.toFixed(4)}`)
  if (typeof info.turns === 'number') push(t('composer:cli.infoTurns'), info.turns)
  if (typeof info.userMessages === 'number') push(t('composer:cli.infoMessages'), info.userMessages)
  // 未知字段也带上，保证统计信息完整可见
  const shown = new Set(['name', 'sessionId', 'sessionFile', 'file', 'cwd', 'model', 'thinkingLevel', 'tokens', 'cost', 'turns', 'userMessages'])
  for (const [k, v] of Object.entries(info)) {
    if (shown.has(k) || v === null || typeof v === 'object') continue
    lines.push(`${k}: ${String(v)}`)
  }
  toast.info(t('composer:cli.sessionInfoTitle'), { description: lines.join('\n'), duration: 15000 })
}

/** `/copy`：复制最后一条助手回复到剪贴板。 */
export async function copyLastAssistant(): Promise<void> {
  const target = currentSession()
  if (!target) return
  const res = await ipcClient.invoke('session.lastAssistantText', target).catch(() => null)
  const text = String(res?.text ?? '').trim()
  if (!text) {
    toast.info(t('composer:cli.nothingToCopy'))
    return
  }
  await navigator.clipboard.writeText(text)
  toast.success(t('composer:cli.copied'))
}
