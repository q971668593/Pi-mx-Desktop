// 锚定菜单定位（移植适配层）。
//
// 上游的 useAnchoredMenuPosition 在 features/workspace/context-menu-shared.ts 里，
// 用户仓库同名文件是更早的分叉版本、没有这个 hook，也不能覆盖（其它功能在用）。
// 画布自带一份等效实现：按触发按钮矩形 + 菜单实测尺寸计算 fixed 坐标，优先向下弹、
// 空间不足时向上翻，始终夹在视口内。
import { useLayoutEffect, useState, type RefObject } from 'react'

export type CanvasMenuPosition = {
  left: number
  top: number
  maxHeight: number
}

function getUiZoom(): number {
  if (typeof document === 'undefined') return 1
  const raw = document.documentElement.style.zoom || getComputedStyle(document.documentElement).zoom
  const parsed = Number.parseFloat(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1
}

function measureMenuBox(el: HTMLElement, zoom: number): { width: number; height: number } {
  const rect = el.getBoundingClientRect()
  const rectW = rect.width > 0 ? rect.width / zoom : 0
  const rectH = rect.height > 0 ? rect.height / zoom : 0
  const borderY = Math.max(0, el.offsetHeight - el.clientHeight)
  const scrollH = el.scrollHeight > 0 ? el.scrollHeight + borderY : 0
  return {
    width: rectW || el.offsetWidth || 180,
    height: Math.max(rectH, scrollH) || el.offsetHeight || 160,
  }
}

export function computeCanvasMenuPosition(params: {
  anchor: { left: number; right: number; top: number; bottom: number }
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
  align?: 'start' | 'end'
  gap?: number
  padding?: number
}): CanvasMenuPosition {
  const pad = params.padding ?? 8
  const gap = params.gap ?? 4
  const vw = Math.max(pad * 2 + 1, params.viewportWidth)
  const vh = Math.max(pad * 2 + 1, params.viewportHeight)
  const maxHeight = Math.max(80, vh - pad * 2)
  const effectiveHeight = Math.min(params.height, maxHeight)

  const rawLeft = params.align === 'start' ? params.anchor.left : params.anchor.right - params.width
  const left = Math.max(pad, Math.min(rawLeft, vw - params.width - pad))

  const downTop = params.anchor.bottom + gap
  const upTop = params.anchor.top - gap - effectiveHeight
  let top: number
  if (downTop + effectiveHeight <= vh - pad) {
    top = downTop
  } else if (upTop >= pad) {
    top = upTop
  } else {
    top = vh - effectiveHeight - pad
  }
  top = Math.max(pad, Math.min(top, vh - effectiveHeight - pad))

  return { left, top, maxHeight }
}

/**
 * 计算「锚定在 trigger 按钮旁边」的 fixed 菜单位置。
 * 打开期间跟随 resize/scroll/尺寸变化实时更新。
 */
export function useCanvasAnchoredMenuPosition(
  open: boolean,
  triggerRef: RefObject<HTMLElement | null>,
  menuRef: RefObject<HTMLElement | null>,
  options: { align?: 'start' | 'end'; gap?: number; deps?: readonly unknown[] } = {},
): CanvasMenuPosition {
  const align = options.align ?? 'end'
  const gap = options.gap ?? 4
  const deps = options.deps ?? []
  const [pos, setPos] = useState<CanvasMenuPosition>({ left: 8, top: 8, maxHeight: 480 })

  useLayoutEffect(() => {
    if (!open) return
    const trigger = triggerRef.current
    const menu = menuRef.current
    if (!trigger || !menu) return
    const update = () => {
      const zoom = getUiZoom()
      const rect = trigger.getBoundingClientRect()
      const { width, height } = measureMenuBox(menu, zoom)
      const next = computeCanvasMenuPosition({
        anchor: {
          left: rect.left / zoom,
          right: rect.right / zoom,
          top: rect.top / zoom,
          bottom: rect.bottom / zoom,
        },
        width,
        height,
        viewportWidth: window.innerWidth / zoom,
        viewportHeight: window.innerHeight / zoom,
        align,
        gap,
      })
      setPos((prev) =>
        prev.left === next.left && prev.top === next.top && prev.maxHeight === next.maxHeight
          ? prev
          : next,
      )
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    observer?.observe(menu)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
      observer?.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, triggerRef, menuRef, align, gap, ...deps])

  return pos
}
