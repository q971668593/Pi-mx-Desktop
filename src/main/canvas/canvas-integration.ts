// AI 画布主进程集成入口（移植适配层）。
//
// 这个模块把画布在主进程侧需要的全部「生命周期钩子」收拢成三个函数，
// 集成者只需要在 src/main/index.ts 里各调用一次（见注释）。
// 之所以存在：任务约束不允许直接改 src/main/index.ts，但媒体协议注册又
// 必须在主进程入口的特定时机执行（scheme 注册早于 app ready，handle 晚于 ready）。
//
// 接线说明（交付报告 05-canvas.md 有完整清单）：
//
//   import { registerCanvasMediaSchemeEarly, installCanvasMediaProtocolAfterReady } from './canvas/canvas-integration'
//
//   // 1. 文件顶部、app.whenReady() 之前（必须同步、最迟不超过 import 完成后立即执行）：
//   registerCanvasMediaSchemeEarly()
//
//   // 2. app.whenReady().then(...) 回调内部：
//   installCanvasMediaProtocolAfterReady()
//
//   // 3. CSP：渲染进程页面的 Content-Security-Policy 需要在 img-src / media-src /
//   //    connect-src 三个指令里各追加 pi-canvas-media: （上游参考见报告）。
import {
  installCanvasMediaProtocol,
  registerCanvasMediaScheme,
  clearAllCanvasMediaGrants,
} from './media-protocol'
import {
  installCanvasPreviewProtocol,
  registerCanvasPreviewScheme,
} from './preview-protocol'
import { clearAllCanvasPreviewContents } from './preview-store'
import { stopAllAdbStreams } from './adb-service'
import { unwatchAllCanvasFiles } from './canvas-file-service'

/**
 * 注册 pi-canvas-media:// 特权 scheme。
 * 必须在 app ready 之前同步调用（Electron 硬性要求），否则媒体零拷贝流式播放不可用。
 */
export function registerCanvasMediaSchemeEarly(): void {
  registerCanvasMediaScheme()
}

/**
 * 安装 pi-canvas-media:// 协议处理器。
 * 必须在 app ready 之后调用（protocol.handle 的运行时约束）。
 */
export function installCanvasMediaProtocolAfterReady(): void {
  installCanvasMediaProtocol()
}

/**
 * 注册 pi-canvas-preview:// 特权 scheme（HTML 预览文档承载协议）。
 * 必须在 app ready 之前同步调用（Electron 硬性要求）。
 */
export function registerCanvasPreviewSchemeEarly(): void {
  registerCanvasPreviewScheme()
}

/**
 * 安装 pi-canvas-preview:// 协议处理器。
 * 必须在 app ready 之后调用（protocol.handle 的运行时约束）。
 */
export function installCanvasPreviewProtocolAfterReady(): void {
  installCanvasPreviewProtocol()
}

/**
 * 应用退出前的画布资源清理：停掉所有 adb 画面轮询、文件 watch 与媒体授权 token。
 * 集成者可选地在 app 'before-quit' / window-all-closed 时调用；不调用也不会泄漏到系统，
 * 只是进程退出时多几毫秒清理时间。
 */
export function disposeCanvasResources(): void {
  try {
    stopAllAdbStreams()
  } catch {
    /* 清理失败不影响退出 */
  }
  try {
    unwatchAllCanvasFiles()
  } catch {
    /* 同上 */
  }
  try {
    clearAllCanvasMediaGrants()
  } catch {
    /* 同上 */
  }
  try {
    clearAllCanvasPreviewContents()
  } catch {
    /* 同上 */
  }
}
