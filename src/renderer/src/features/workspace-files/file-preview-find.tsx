import { useEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'

/**
 * 文件预览查找条：高亮走 CSS Custom Highlight API，不碰 window.getSelection()。
 * 之前用 selection.addRange 做高亮，每敲一个字就把输入框里的光标/输入法组词状态抢走，
 * 中文输入法下删到剩 1 个字时就会丢焦点；改成 ::highlight 后输入和候选词都不受影响。
 */
const HIGHLIGHT_ALL = 'pi-file-find'
const HIGHLIGHT_CURRENT = 'pi-file-find-current'
// 超大文件里单字查询命中太多，只画前 N 个，其余只计数，避免一次建几万个 Range 卡死。
const MAX_HIGHLIGHT_RANGES = 1000

type HighlightsLike = {
  set: (name: string, highlight: unknown) => void
  delete: (name: string) => void
}

function highlightsApi(): HighlightsLike | null {
  try {
    const api = (CSS as unknown as { highlights?: HighlightsLike })?.highlights
    if (api && typeof api.set === 'function' && typeof (globalThis as unknown as { Highlight?: unknown }).Highlight === 'function') return api
  } catch { /* 旧内核/测试环境没有，直接走兜底 */ }
  return null
}

function clearHighlights() {
  try {
    highlightsApi()?.delete(HIGHLIGHT_ALL)
    highlightsApi()?.delete(HIGHLIGHT_CURRENT)
  } catch { /* 忽略 */ }
}

export function FilePreviewFind({ container, frame, revision, onClose }: {
  container: RefObject<HTMLDivElement>
  frame: RefObject<HTMLIFrameElement>
  revision: string
  onClose: () => void
}) {
  const { t } = useTranslation('files')
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [count, setCount] = useState(0)
  const [domVersion, setDomVersion] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => { input.current?.focus() }, [])

  useEffect(() => {
    const root = container.current
    if (!root) return
    let frameId = 0
    const observer = new MutationObserver((records) => {
      if (!records.some((record) => !(record.target instanceof Element ? record.target : record.target.parentElement)?.closest('[data-file-find]'))) return
      cancelAnimationFrame(frameId)
      frameId = requestAnimationFrame(() => setDomVersion((current) => current + 1))
    })
    observer.observe(root, { subtree: true, childList: true, characterData: true })
    return () => { observer.disconnect(); cancelAnimationFrame(frameId) }
  }, [container])

  useEffect(() => {
    if (!query || !container.current || frame.current) { setCount(0); clearHighlights(); return }
    const walker = document.createTreeWalker(container.current, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    let node: Node | null
    while ((node = walker.nextNode())) {
      if (node.parentElement?.closest('[data-file-find]')) continue
      nodes.push(node as Text)
    }
    const text = nodes.map((item) => item.data).join('')
    const lower = text.toLocaleLowerCase()
    const needle = query.toLocaleLowerCase()
    const matches: number[] = []
    for (let position = lower.indexOf(needle); position >= 0; position = lower.indexOf(needle, position + needle.length)) matches.push(position)
    setCount(matches.length)
    const api = highlightsApi()
    if (!api) {
      // 兜底（无 Highlight API 的旧内核）：保持老的选择区高亮，仅把当前命中选中。
      if (!matches.length) return
      const at = ((index % matches.length) + matches.length) % matches.length
      const start = matches[at]
      const end = start + needle.length
      let offset = 0
      let startNode: Text | undefined
      let endNode: Text | undefined
      let startOffset = 0
      let endOffset = 0
      for (const item of nodes) {
        const next = offset + item.length
        if (!startNode && start < next) { startNode = item; startOffset = start - offset }
        if (end <= next) { endNode = item; endOffset = end - offset; break }
        offset = next
      }
      if (startNode && endNode) {
        try {
          const range = document.createRange()
          range.setStart(startNode, startOffset)
          range.setEnd(endNode, endOffset)
          const selection = window.getSelection()
          // 只动预览区里的选区：光标在输入框里时不动它，避免抢焦点/打断输入法。
          const anchor = selection?.anchorNode
          const anchorInPreview = !!anchor && container.current.contains(anchor instanceof Element ? anchor : anchor.parentElement)
            && !(anchor instanceof Element ? anchor : anchor.parentElement)?.closest('[data-file-find]')
          if (!anchor || anchorInPreview) {
            selection?.removeAllRanges()
            selection?.addRange(range)
          }
          startNode.parentElement?.scrollIntoView({ block: 'nearest' })
        } catch { /* 选区越界就跳过，不影响计数 */ }
      }
      return
    }
    if (!matches.length) { clearHighlights(); return }
    try {
      const HighlightCtor = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight
      const ranges: Range[] = []
      const limit = Math.min(matches.length, MAX_HIGHLIGHT_RANGES)
      for (let i = 0; i < limit; i++) {
        const start = matches[i]
        const end = start + needle.length
        let offset = 0
        let startNode: Text | undefined
        let endNode: Text | undefined
        let startOffset = 0
        let endOffset = 0
        for (const item of nodes) {
          const next = offset + item.length
          if (!startNode && start < next) { startNode = item; startOffset = start - offset }
          if (end <= next) { endNode = item; endOffset = end - offset; break }
          offset = next
        }
        if (!startNode || !endNode) continue
        const range = document.createRange()
        range.setStart(startNode, startOffset)
        range.setEnd(endNode, endOffset)
        ranges.push(range)
      }
      api.set(HIGHLIGHT_ALL, new HighlightCtor(...ranges))
      const at = ((index % matches.length) + matches.length) % matches.length
      const activeRange = ranges[Math.min(at, ranges.length - 1)]
      if (activeRange) {
        api.set(HIGHLIGHT_CURRENT, new HighlightCtor(activeRange))
        activeRange.startContainer.parentElement?.scrollIntoView({ block: 'nearest' })
      } else {
        api.delete(HIGHLIGHT_CURRENT)
      }
    } catch {
      clearHighlights()
    }
    return () => { /* 下一次查询/卸载时由 effect 头部清理，避免闪烁 */ }
  }, [query, index, container, frame, revision, domVersion])

  useEffect(() => () => clearHighlights(), [])

  const move = (direction: number) => {
    if (frame.current) frame.current.contentWindow?.postMessage({ type: 'pi-desktop:find-in-preview', query, backwards: direction < 0 }, '*')
    else setIndex((current) => current + direction)
  }

  return <div data-file-find className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1 text-[12px]">
    <input ref={input} value={query} placeholder={t('preview.find')} className="min-w-0 flex-1 rounded border border-border bg-transparent px-2 py-1 outline-none" onChange={(event) => { setQuery(event.target.value); setIndex(0) }} onKeyDown={(event) => {
      if (event.key === 'Enter') move(event.shiftKey ? -1 : 1)
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose() }
    }} />
    {!frame.current ? <span className="text-foreground-secondary">{count ? ((index % count + count) % count) + 1 : 0}/{count}</span> : null}
    <button type="button" title={t('preview.previous')} onClick={() => move(-1)}>↑</button><button type="button" title={t('preview.next')} onClick={() => move(1)}>↓</button><button type="button" aria-label={t('preview.closeFind')} onClick={onClose}>×</button>
  </div>
}
