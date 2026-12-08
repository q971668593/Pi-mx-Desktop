/**
 * @pi-desktop/session-ui — 会话 UI 协议与纯逻辑层（T9 抽包第一增量）。
 * 边界：本包内模块不许 import electron / src/main / src/renderer / react（组件层迁入前）。
 */
export * from './envelope'
export * from './format'
export * from './schema'
export * from './protocol'
export * from './chart-math'
export * from './gantt-math'
export * from './line-diff'

// 图标系统（T9 增量3整体迁入——settings 读取器由宿主注入）
export * from './icons'
