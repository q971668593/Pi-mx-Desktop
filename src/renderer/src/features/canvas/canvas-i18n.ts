// 画布 i18n 资源注入（移植适配层）。
//
// 上游把 canvas 命名空间直接写进 lib/i18n.ts 的 resources 表；
// 本仓库 i18n.ts 是共享文件不做侵入修改，画布在模块加载时用
// addResourceBundle 动态注入 zh/en 两份资源。bundle 在本模块 import 时
// 即注入（同步），面板首次渲染前就能取到词条；语言切换由 i18next 自身处理。
import i18n from '@renderer/lib/i18n'
import zhCanvas from '@renderer/locales/zh/canvas.json'
import enCanvas from '@renderer/locales/en/canvas.json'

let injected = false

/** 幂等注入 canvas 命名空间的语言资源。 */
export function ensureCanvasI18n(): void {
  if (injected) return
  injected = true
  i18n.addResourceBundle('zh', 'canvas', zhCanvas, true, true)
  i18n.addResourceBundle('en', 'canvas', enCanvas, true, true)
}

ensureCanvasI18n()
