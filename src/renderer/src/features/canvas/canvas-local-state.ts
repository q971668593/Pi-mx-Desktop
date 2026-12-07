// 画布本地 UI 状态（移植适配层）。
//
// 上游把 canvasChatExpand / shellCanvasHeaderMode 放在全局 ui-store 与 uiCustomization 里，
// 用户仓库的 ui-store 是另一套分叉骨架，不能直接加字段（会扩散到序列化与测试）。
// 因此画布自身的展开/头显状态独立成一个小 store，画布 feature 内部自给自足；
// 「展开画布占满对话区」的布局联动由集成者在 shell 层消费本 store（见交付报告）。
import { create } from 'zustand'

export type CanvasHeaderMode = 'always' | 'multi-only' | 'never'

const HEADER_MODE_KEY = 'pi-canvas-header-mode'

function loadHeaderMode(): CanvasHeaderMode {
  try {
    const raw = localStorage.getItem(HEADER_MODE_KEY)
    if (raw === 'always' || raw === 'multi-only' || raw === 'never') return raw
  } catch {
    /* localStorage 不可用就用默认值 */
  }
  return 'always'
}

interface CanvasLocalUiState {
  /** 画布舞台横向展开（占满对话区宽度）。 */
  canvasChatExpand: boolean
  /** 画布头部（surface 标签条）的显隐模式。 */
  canvasHeaderMode: CanvasHeaderMode
  setCanvasChatExpand: (on: boolean) => void
  toggleCanvasChatExpand: () => void
  setCanvasHeaderMode: (mode: CanvasHeaderMode) => void
}

export const useCanvasLocalUi = create<CanvasLocalUiState>((set) => ({
  canvasChatExpand: false,
  canvasHeaderMode: loadHeaderMode(),
  setCanvasChatExpand: (on) => set({ canvasChatExpand: on }),
  toggleCanvasChatExpand: () => set((s) => ({ canvasChatExpand: !s.canvasChatExpand })),
  setCanvasHeaderMode: (mode) => {
    try {
      localStorage.setItem(HEADER_MODE_KEY, mode)
    } catch {
      /* 忽略持久化失败 */
    }
    set({ canvasHeaderMode: mode })
  },
}))
