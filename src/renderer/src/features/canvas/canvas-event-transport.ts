// 画布事件订阅（移植适配层）。
//
// 上游的做法：preload 直接监听 `ipc:canvas-event` 通道并暴露 onCanvasEvent，
// renderer 的 ipc-client 再转发出来。本仓库不能改 src/preload/，
// 所以画布主进程侧改为把事件原样混入既有的 `ipc:events`（onEvent）总线
// （见 src/main/canvas/canvas-event-bridge.ts），这里从 onAppEvent 里把
// `canvas-*` 类型的事件挑出来还原成 CanvasEvent。
//
// 如果集成者最终选择在 preload 补上 onCanvasEvent（上游原版路径），
// 把本文件改成转发即可，画布其余代码不用动。
import type { CanvasEvent } from '@shared/canvas-types'
import { onAppEvent } from '@renderer/lib/ipc-client'

const CANVAS_EVENT_PREFIX = 'canvas-'

function isCanvasEventPayload(payload: unknown): payload is CanvasEvent {
  return (
    !!payload &&
    typeof payload === 'object' &&
    typeof (payload as { type?: unknown }).type === 'string' &&
    (payload as { type: string }).type.startsWith(CANVAS_EVENT_PREFIX)
  )
}

/**
 * 订阅画布事件（tool 调用 / adb 帧 / adb 状态 / 文件变更）。
 * 返回取消订阅函数；preload 未暴露通道时退化为空调用（上游原版路径同理）。
 */
export function onCanvasEvent(callback: (event: CanvasEvent) => void): () => void {
  // 优先走上游原版专用通道（若集成者已在 preload 中暴露）
  const legacy = (
    window as unknown as {
      piDesktop?: { onCanvasEvent?: (cb: (event: CanvasEvent) => void) => () => void }
    }
  ).piDesktop?.onCanvasEvent
  if (legacy) return legacy(callback)

  // 移植适配路径：画布事件混在通用 AppEvent 总线里，按 type 前缀挑出来
  return onAppEvent((event) => {
    if (isCanvasEventPayload(event)) callback(event)
  })
}
