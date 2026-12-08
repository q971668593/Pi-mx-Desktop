/**
 * Canvas HTML preview content store (pure module — no Electron import so it stays
 * unit-testable under node:test).
 *
 * 背景：生产包主进程会给所有响应头注入 `script-src 'self'` 的 CSP，
 * srcdoc iframe 会继承它，导致预览里的内联 <script> 全部被静默拦截
 * （dev 下跳过注入所以正常）。改走 `pi-canvas-preview://` 自定义协议后，
 * 预览文档拥有自己的响应头/CSP，脚本恢复执行；iframe 保持
 * `sandbox="allow-scripts"`（无 allow-same-origin，不透明 origin，只能 postMessage）。
 */
import { randomUUID } from 'node:crypto'

export const CANVAS_PREVIEW_SCHEME = 'pi-canvas-preview'
export const CANVAS_PREVIEW_HOST = 'view'

/** 单个预览文档上限 8MB；内存里最多保留 64 份（LRU 淘汰最旧）。 */
export const MAX_PREVIEW_BYTES = 8_000_000
export const MAX_PREVIEW_DOCS = 64

/**
 * 预览文档自己的 CSP：只放行内联脚本/样式与 data:/blob: 图片，
 * 对外连接与插件一律禁止。iframe 沙盒（opaque origin）是第二道墙。
 */
export const CANVAS_PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ')

interface PreviewDoc {
  token: string
  html: string
  version: number
  updatedAt: number
}

const docsByToken = new Map<string, PreviewDoc>()

export function buildCanvasPreviewUrl(token: string, version: number): string {
  return `${CANVAS_PREVIEW_SCHEME}://${CANVAS_PREVIEW_HOST}/${token}?v=${version}`
}

/** 从预览 URL 里解析 token；形状不对返回 null。 */
export function parseCanvasPreviewToken(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== `${CANVAS_PREVIEW_SCHEME}:` || parsed.hostname !== CANVAS_PREVIEW_HOST) return null
  const token = parsed.pathname.replace(/^\/+/, '').split('/')[0] ?? ''
  if (!/^[0-9a-f-]{8,64}$/i.test(token)) return null
  return token
}

/** 注册一份预览 HTML，返回不可猜测的 token 与可直接挂到 iframe src 的 URL。 */
export function registerCanvasPreviewContent(html: string): { token: string; url: string; version: number } {
  if (typeof html !== 'string' || html.length === 0 || html.length > MAX_PREVIEW_BYTES) {
    throw new Error('invalid_preview_html')
  }
  if (docsByToken.size >= MAX_PREVIEW_DOCS) {
    const oldest = docsByToken.keys().next().value
    if (oldest) docsByToken.delete(oldest)
  }
  const token = randomUUID().replace(/-/g, '')
  const doc: PreviewDoc = { token, html, version: 1, updatedAt: Date.now() }
  docsByToken.set(token, doc)
  return { token, url: buildCanvasPreviewUrl(token, doc.version), version: doc.version }
}

/** 原地更新已注册文档（URL 的 v 参数 +1，配合 no-store 跳过缓存）。 */
export function updateCanvasPreviewContent(
  token: string,
  html: string,
): { url: string; version: number } | null {
  const doc = docsByToken.get(token)
  if (!doc) return null
  if (typeof html !== 'string' || html.length === 0 || html.length > MAX_PREVIEW_BYTES) {
    throw new Error('invalid_preview_html')
  }
  doc.html = html
  doc.version += 1
  doc.updatedAt = Date.now()
  return { url: buildCanvasPreviewUrl(token, doc.version), version: doc.version }
}

export function getCanvasPreviewContent(token: string): string | null {
  return docsByToken.get(token)?.html ?? null
}

export function revokeCanvasPreviewContent(token: string): boolean {
  return docsByToken.delete(token)
}

export function clearAllCanvasPreviewContents(): void {
  docsByToken.clear()
}

/** 仅供测试 introspection。 */
export function getCanvasPreviewCount(): number {
  return docsByToken.size
}
