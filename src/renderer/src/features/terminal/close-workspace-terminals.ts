import { ipcClient } from '@renderer/lib/ipc-client'
import { terminalActions, useTerminalStore } from './terminal-store'
import { workspacePathsEqual } from '@shared/workspace-path'

function normPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function pathWithinOrEqual(path: string | undefined, root: string): boolean {
  if (!path) return false
  if (workspacePathsEqual(path, root)) return true
  const child = normPath(path)
  const parent = normPath(root)
  return parent.length > 0 && child.startsWith(`${parent}/`)
}

/**
 * 关闭归属指定项目的所有终端（含正在跑 git 命令的窗口）：
 * 终端 tab 按 workspace 归属记录，这里把命中项目的 tab 逐 pane 正常关闭
 * （清实例 + 发 terminal.kill，跟手动点 × 同链路），进程不会留在后台。
 * 返回实际关闭的 pane 数量。
 */
export async function closeWorkspaceTerminals(paths: string[]): Promise<number> {
  const targets = paths.filter(Boolean)
  if (targets.length === 0) return 0
  const tabs = useTerminalStore.getState().tabs
  const matched = tabs.filter((tab) =>
    targets.some((root) => workspacePathsEqual(tab.workspace, root) || pathWithinOrEqual(tab.cwd, root)),
  )
  if (matched.length === 0) return 0
  const { disposeTerminalInstance } = await import('./terminal-pane')
  let closed = 0
  for (const tab of matched) {
    for (const pane of tab.panes) {
      terminalActions.closePane(pane.ptyId)
      disposeTerminalInstance(pane.ptyId)
      if (pane.exited === undefined) {
        await ipcClient.invoke('terminal.kill', { id: pane.ptyId }).catch(() => {})
      }
      closed += 1
    }
  }
  return closed
}
