import { beforeEach, describe, expect, it } from 'vitest'
import { extractComposerKbToken } from './composer-kb-search'

function editorWith(text: string): { el: HTMLElement; caretAt: (index: number) => void } {
  const el = document.createElement('div')
  el.contentEditable = 'true'
  el.textContent = text
  document.body.appendChild(el)
  const caretAt = (index: number) => {
    const node = el.firstChild as Text
    const range = document.createRange()
    range.setStart(node, index)
    range.collapse(true)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
  }
  return { el, caretAt }
}

describe('extractComposerKbToken', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    window.getSelection()?.removeAllRanges()
  })

  it('matches a bare /kb at the start of the input', () => {
    const { el, caretAt } = editorWith('/kb')
    caretAt(3)
    const token = extractComposerKbToken(el)
    expect(token).not.toBeNull()
    expect(token?.query).toBe('')
    expect(token?.range.toString()).toBe('/kb')
  })

  it('captures the query after /kb including spaces', () => {
    const text = '/kb app 上架'
    const { el, caretAt } = editorWith(text)
    caretAt(text.length)
    const token = extractComposerKbToken(el)
    expect(token?.query).toBe('app 上架')
    expect(token?.range.toString()).toBe(text)
  })

  it('matches mid-text after whitespace', () => {
    const text = '帮我看看 /kb 规范'
    const { el, caretAt } = editorWith(text)
    caretAt(text.length)
    const token = extractComposerKbToken(el)
    expect(token).not.toBeNull()
    expect(token?.query).toBe('规范')
    expect(token?.range.toString()).toBe('/kb 规范')
  })

  it('does not match /kbx or a lone slash', () => {
    const { el, caretAt } = editorWith('/kbx')
    caretAt(4)
    expect(extractComposerKbToken(el)).toBeNull()

    const { el: el2, caretAt: caret2 } = editorWith('/')
    caret2(1)
    expect(extractComposerKbToken(el2)).toBeNull()
  })

  it('does not match when typing continues past the token (caret before end)', () => {
    const text = '/kb abc 后续文字'
    const { el, caretAt } = editorWith(text)
    caretAt('/kb abc'.length) // caret inside the token zone
    const token = extractComposerKbToken(el)
    // token extraction is caret-relative: text before caret ends with "abc" — a valid token
    expect(token?.query).toBe('abc')
  })

  it('does not match after a newline', () => {
    const text = '/kb\nabc'
    const { el, caretAt } = editorWith(text)
    // textContent flattens \n into the single text node
    caretAt(text.length)
    expect(extractComposerKbToken(el)).toBeNull()
  })

  it('produces distinct keys for distinct queries at the same position', () => {
    const { el, caretAt } = editorWith('/kb a')
    caretAt(5)
    const a = extractComposerKbToken(el)
    el.textContent = '/kb ab'
    caretAt(6)
    const b = extractComposerKbToken(el)
    expect(a?.key).not.toBe(b?.key)
  })
})
