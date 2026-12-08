import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const read = (p) => readFileSync(join(root, p), 'utf8')

/**
 * 画布 HTML 预览改走 pi-canvas-preview:// 协议（替代 srcDoc）：
 * 生产包全局 CSP（script-src 'self'）会被 srcdoc 继承并静默拦截内联脚本。
 * 本契约锁死：store 纯模块 → protocol 装配 → index 接线+CSP 豁免 → IPC 通道 → 渲染侧切 src。
 */
describe('canvas preview protocol wiring', () => {
  it('preview-store 是纯模块（无 electron 导入），URL 形状稳定', () => {
    const src = read('src/main/canvas/preview-store.ts')
    assert.ok(!src.includes("from 'electron'"), 'store 不得导入 electron，保持 node:test 可直测')
    assert.ok(src.includes('pi-canvas-preview'), 'scheme 常量')
    assert.ok(src.includes('MAX_PREVIEW_BYTES'), '单文档上限')
    assert.ok(src.includes('registerCanvasPreviewContent'), 'register')
    assert.ok(src.includes('updateCanvasPreviewContent'), 'update')
    assert.ok(src.includes('revokeCanvasPreviewContent'), 'revoke')
    assert.ok(src.includes("script-src 'unsafe-inline'"), '预览自带 CSP 放行内联脚本')
  })

  it('protocol 模块注册 scheme + handle 且自带 no-store/CSP 响应头', () => {
    const src = read('src/main/canvas/preview-protocol.ts')
    assert.ok(src.includes('registerSchemesAsPrivileged'), '特权 scheme 注册')
    assert.ok(src.includes('protocol.handle(CANVAS_PREVIEW_SCHEME'), 'handle 安装')
    assert.ok(src.includes('no-store'), '禁用缓存')
    assert.ok(src.includes('Content-Security-Policy'), '自带 CSP 响应头')
    assert.ok(src.includes('text/html'), 'HTML Content-Type')
  })

  it('index.ts 在正确时机接线且全局 CSP 注入豁免预览协议', () => {
    const src = read('src/main/index.ts')
    assert.ok(src.includes('registerCanvasPreviewSchemeEarly()'), 'ready 前注册 scheme')
    assert.ok(src.includes('installCanvasPreviewProtocolAfterReady()'), 'ready 后安装 handle')
    assert.ok(
      src.includes("startsWith('pi-canvas-preview://')"),
      '生产包全局 CSP 注入必须豁免预览协议否则脚本再次被拦截',
    )
  })

  it('canvas IPC handlers 注册 preview 三通道并在退出时清理', () => {
    const src = read('src/main/ipc/handlers/canvas.ts')
    for (const ch of ['ipc:canvas.preview.register', 'ipc:canvas.preview.update', 'ipc:canvas.preview.revoke']) {
      assert.ok(src.includes(`'${ch}'`), `缺失通道 ${ch}`)
    }
    assert.ok(src.includes('clearAllCanvasPreviewContents()'), 'before-quit 清理预览 store')
  })

  it('生成白名单包含 preview 三通道（gen:ipc 已跑）', () => {
    const gen = read('packages/shared/ipc-channels.generated.ts')
    for (const ch of ['ipc:canvas.preview.register', 'ipc:canvas.preview.update', 'ipc:canvas.preview.revoke']) {
      assert.ok(gen.includes(`'${ch}'`), `白名单缺失 ${ch}`)
    }
  })

  it('渲染侧 iframe 改走 src（协议 URL），失败回退 srcDoc', () => {
    const src = read('src/renderer/src/features/canvas/surfaces/sandbox-html-surface.tsx')
    assert.ok(src.includes('canvas.preview.register'), '注册预览内容')
    assert.ok(src.includes('canvas.preview.update'), '更新预览内容')
    assert.ok(src.includes('canvas.preview.revoke'), '释放预览内容')
    assert.ok(src.includes('src={previewUrl ?? undefined}'), 'iframe 使用 src')
    assert.ok(src.includes('srcDoc={previewUrl ? undefined : srcDoc}'), '失败回退 srcDoc')
  })
})
