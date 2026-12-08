import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { FilePreviewFind } from './file-preview-find'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}))

afterEach(() => cleanup())

// jsdom has no layout engine: scrollIntoView is exercised in real browsers only.
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function () {}
}

function Harness({ text, onClose }: { text: string; onClose?: () => void }) {
  const container = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  return (
    <div ref={container}>
      <p>{text}</p>
      <FilePreviewFind container={container} frame={frame} revision="false:text" onClose={onClose ?? (() => {})} />
    </div>
  )
}

describe('file preview find focus', () => {
  it('keeps focus in the input when the query is deleted down to empty', () => {
    render(<Harness text="右侧知识库产品方案右侧知识库" />)
    const input = screen.getByPlaceholderText('preview.find') as HTMLInputElement
    // auto-focus on mount
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: '知识库' } })
    expect(document.activeElement).toBe(input)
    // delete down to one char
    fireEvent.change(input, { target: { value: '知' } })
    expect(document.activeElement).toBe(input)
    // delete the last char -> empty
    fireEvent.change(input, { target: { value: '' } })
    expect(document.activeElement).toBe(input)
  })

  it('closes on Escape without letting the event bubble to global handlers', () => {
    const onClose = vi.fn()
    render(<Harness text="hello world" onClose={onClose} />)
    const input = screen.getByPlaceholderText('preview.find') as HTMLInputElement
    input.focus()
    const stopped = fireEvent.keyDown(input, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    // stopPropagation was called: React Testing Library returns false when defaultPrevented.
    expect(stopped).toBe(false)
  })

  it('uses CSS highlights instead of stealing the document selection when available', () => {
    const set = vi.fn()
    const del = vi.fn()
    const HighlightMock = vi.fn(function (this: unknown, ...ranges: Range[]) {
      return { ranges }
    })
    Object.defineProperty(CSS, 'highlights', { value: { set, delete: del }, configurable: true })
    Object.defineProperty(globalThis, 'Highlight', { value: HighlightMock, configurable: true })
    try {
      render(<Harness text="知识库产品知识库" />)
      const input = screen.getByPlaceholderText('preview.find') as HTMLInputElement
      fireEvent.change(input, { target: { value: '知识库' } })
      expect(set).toHaveBeenCalled()
      // 高亮走了 CSS.highlights：文档选区里不能出现预览正文的 range，
      // 输入框的光标/输入法组词状态全程没人动。
      const sel = window.getSelection()
      const previewTouched = sel && Array.from({ length: sel.rangeCount }, (_, i) => sel.getRangeAt(i))
        .some((r) => r.startContainer.parentElement?.closest('p'))
      expect(previewTouched ?? false).toBe(false)
      expect(document.activeElement).toBe(input)
      fireEvent.change(input, { target: { value: '' } })
      expect(document.activeElement).toBe(input)
    } finally {
      delete (CSS as unknown as Record<string, unknown>).highlights
      delete (globalThis as Record<string, unknown>).Highlight
    }
  })
})
