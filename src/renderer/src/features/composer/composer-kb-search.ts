// /kb trigger token extraction for the composer. Mirrors composer-file-search.ts but matches
// a literal `/kb` prefix instead of `@`: typing `/kb` or `/kb 上架` opens the knowledge picker,
// and the picked entry replaces the whole token with a kb chip.

import type { ComposerFileToken } from './composer-file-search'

// The collect/point helpers in composer-file-search are not exported; re-implement the small
// DOM walking here so the two extractors can evolve independently.
interface ComposerDomPoint {
  node: Node
  offset: number
  index: number
}

function collectComposerText(el: HTMLElement): { text: string; points: ComposerDomPoint[] } {
  let text = ''
  const points: ComposerDomPoint[] = []
  const walk = (node: Node) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        const value = child.nodeValue || ''
        for (let offset = 0; offset <= value.length; offset += 1) {
          points.push({ node: child, offset, index: text.length + offset })
        }
        text += value
        return
      }
      if (child.nodeType !== Node.ELEMENT_NODE) return
      const element = child as HTMLElement
      if (element.dataset.attachmentPath) return
      if (element.tagName === 'BR') {
        text += '\n'
        return
      }
      walk(element)
    })
  }
  walk(el)
  return { text, points }
}

function pointIndex(points: ComposerDomPoint[], node: Node, offset: number): number | null {
  const exact = points.find((point) => point.node === node && point.offset === offset)
  return exact?.index ?? null
}

function domPointAt(points: ComposerDomPoint[], index: number): ComposerDomPoint | null {
  for (let i = points.length - 1; i >= 0; i -= 1) {
    if (points[i].index === index) return points[i]
  }
  return null
}

const KB_TOKEN_RE = /(?:^|\s)\/kb(?:[^\S\n]+([^\n]*))?$/

/**
 * Returns the active `/kb` token at the caret, or null. The query may be empty (bare `/kb`),
 * which lists everything. `key` includes the token start + query so edits re-trigger search.
 */
export function extractComposerKbToken(el: HTMLElement): ComposerFileToken | null {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return null
  const caretRange = selection.getRangeAt(0)
  if (!caretRange.collapsed) return null
  if (!el.contains(caretRange.startContainer)) return null
  const { text, points } = collectComposerText(el)
  const caretIndex = pointIndex(points, caretRange.startContainer, caretRange.startOffset)
  if (caretIndex == null) return null
  const beforeCaret = text.slice(0, caretIndex).replace(/\u200B/g, '')
  const match = beforeCaret.match(KB_TOKEN_RE)
  if (!match) return null
  const tokenText = match[0].replace(/^\s/, '') // drop the leading whitespace separator
  const slashIndex = caretIndex - tokenText.length
  const start = domPointAt(points, slashIndex)
  const end = domPointAt(points, caretIndex)
  if (!start || !end) return null
  const range = document.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset)
  const query = (match[1] ?? '').trim()
  return { query, key: `kb:${slashIndex}:${query}`, range }
}
