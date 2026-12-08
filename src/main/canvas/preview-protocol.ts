/**
 * `pi-canvas-preview://` 协议：承载 AI 画布 HTML 预览文档。
 *
 * 为什么不用 srcDoc：生产包主进程对所有响应注入 `script-src 'self'` 的 CSP，
 * srcdoc iframe 会继承它 → 预览里的内联 <script> 被静默拦截（无报错、无运行）。
 * 自定义协议的文档拥有自己的响应头/CSP，脚本恢复执行。
 * iframe 侧保持 `sandbox="allow-scripts"`（无 allow-same-origin → opaque origin，
 * 预览脚本只能通过已有的 postMessage 桥与宿主通信）。
 */
import { protocol } from 'electron'
import {
  CANVAS_PREVIEW_CSP,
  CANVAS_PREVIEW_HOST,
  CANVAS_PREVIEW_SCHEME,
  getCanvasPreviewContent,
  parseCanvasPreviewToken,
} from './preview-store'

export { CANVAS_PREVIEW_SCHEME } from './preview-store'

function previewNotFound(): Response {
  return new Response('canvas preview not found', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

export function handleCanvasPreviewRequest(request: Request): Response {
  if (request.method !== 'GET') return previewNotFound()
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return previewNotFound()
  }
  if (url.hostname !== CANVAS_PREVIEW_HOST) return previewNotFound()
  const token = parseCanvasPreviewToken(request.url)
  if (!token) return previewNotFound()
  const html = getCanvasPreviewContent(token)
  if (html === null) return previewNotFound()
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': CANVAS_PREVIEW_CSP,
      'Cache-Control': 'no-store',
    },
  })
}

let schemeRegistered = false
let protocolInstalled = false

/** 必须在 app ready 之前同步调用（Electron 硬性要求）。 */
export function registerCanvasPreviewScheme(): void {
  if (schemeRegistered) return
  schemeRegistered = true
  protocol.registerSchemesAsPrivileged([
    {
      scheme: CANVAS_PREVIEW_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
      },
    },
  ])
}

/** app ready 之后调用一次。 */
export function installCanvasPreviewProtocol(): void {
  if (protocolInstalled) return
  protocolInstalled = true
  protocol.handle(CANVAS_PREVIEW_SCHEME, (request) => handleCanvasPreviewRequest(request))
}
