// 画布事件下发桥（移植适配层）。
//
// 上游用独立 IPC 通道 `ipc:canvas-event` 直发渲染进程（preload 里专门监听）。
// 本仓库不能改 src/preload/，因此这里把画布事件混入既有的 `ipc:events`
// 通用事件总线——preload 的 onEvent 不做通道 allowlist 校验，渲染侧
// canvas-event-transport.ts 按 `canvas-*` 类型前缀还原出原事件。
// 事件载荷形状与上游 CanvasEvent 完全一致，只是走了另一条传输线。
import type { CanvasEvent } from '@shared/canvas-types'
import { getMainWindow } from '../window'

/**
 * 把画布事件发给渲染进程主窗口。
 * 返回 false 表示窗口不存在（与上游 send 失败语义一致）。
 */
export function sendCanvasEventToRenderer(event: CanvasEvent): boolean {
  const win = getMainWindow()
  if (!win || win.isDestroyed()) return false
  // `ipc:events` 是 preload 已监听的既有通道；AppEvent 联合类型里虽没有
  // canvas-* 成员，但渲染侧的分发对未知 type 是容错直通的。
  win.webContents.send('ipc:events', event)
  return true
}
