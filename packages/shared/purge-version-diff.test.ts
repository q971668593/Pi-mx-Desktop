import { describe, expect, it } from 'vitest'
import { PURGE_DIFF_MAX_LINES, diffPurgeText } from './purge-version-diff'

describe('diffPurgeText（人设快照行级对比）', () => {
  it('完全相同：全部 equal，无增删', () => {
    const r = diffPurgeText('a\nb\nc\n', 'a\nb\nc\n')
    expect(r.added).toBe(0)
    expect(r.removed).toBe(0)
    expect(r.coarse).toBe(false)
    expect(r.lines.map((l) => l.type)).toEqual(['equal', 'equal', 'equal'])
    expect(r.lines[2]).toMatchObject({ text: 'c', beforeLine: 3, afterLine: 3 })
  })

  it('中间改一行：只标这一行为一删一增', () => {
    const r = diffPurgeText('a\nb\nc\n', 'a\nB\nc\n')
    expect(r.added).toBe(1)
    expect(r.removed).toBe(1)
    expect(r.lines.filter((l) => l.type === 'del').map((l) => l.text)).toEqual(['b'])
    expect(r.lines.filter((l) => l.type === 'add').map((l) => l.text)).toEqual(['B'])
    // equal 行两边行号都要有
    const last = r.lines[r.lines.length - 1]!
    expect(last).toMatchObject({ type: 'equal', text: 'c', beforeLine: 3, afterLine: 3 })
  })

  it('纯新增：最后加两行，前面全是 equal', () => {
    const r = diffPurgeText('a\n', 'a\nb\nc\n')
    expect(r.added).toBe(2)
    expect(r.removed).toBe(0)
    expect(r.lines.filter((l) => l.type === 'add').map((l) => l.afterLine)).toEqual([2, 3])
  })

  it('纯删除：删掉末尾一行', () => {
    const r = diffPurgeText('a\nb\nc\n', 'a\nb\n')
    expect(r.removed).toBe(1)
    expect(r.lines.filter((l) => l.type === 'del').map((l) => l.beforeLine)).toEqual([3])
  })

  it('CRLF 与 LF 视为同一份内容', () => {
    const r = diffPurgeText('a\r\nb\r\n', 'a\nb\n')
    expect(r.added).toBe(0)
    expect(r.removed).toBe(0)
  })

  it('两边都空：不产生行', () => {
    expect(diffPurgeText('', '')).toEqual({ lines: [], added: 0, removed: 0, coarse: false })
  })

  it('超出阈值退化成粗粒度（公共前缀 + 中间整块 + 公共后缀），不卡死', () => {
    const n = PURGE_DIFF_MAX_LINES + 10
    const before = Array.from({ length: n }, (_, i) => `line ${i}`)
    const after = [...before]
    after[Math.floor(n / 2)] = 'CHANGED'
    const r = diffPurgeText(`${before.join('\n')}\n`, `${after.join('\n')}\n`)
    expect(r.coarse).toBe(true)
    expect(r.removed).toBeGreaterThan(0)
    expect(r.added).toBeGreaterThan(0)
    // 头尾仍被认作相同，说明没有退化成「全删全加」
    expect(r.lines[0]?.type).toBe('equal')
    expect(r.lines[r.lines.length - 1]?.type).toBe('equal')
    // 行号在粗粒度下也不串位
    const tailEqual = r.lines[r.lines.length - 1]!
    expect(tailEqual.beforeLine).toBe(tailEqual.afterLine + (n - n))
  })

  it('粗粒度下长度不一致时尾部行号也对得上', () => {
    const n = PURGE_DIFF_MAX_LINES + 5
    const base = Array.from({ length: n }, (_, i) => `line ${i}`)
    const mid = Math.floor(n / 2)
    const after = [...base.slice(0, mid), 'INJECTED 1', 'INJECTED 2', ...base.slice(mid)]
    const r = diffPurgeText(base.join('\n'), after.join('\n'))
    expect(r.coarse).toBe(true)
    const tail = r.lines[r.lines.length - 1]!
    expect(tail.type).toBe('equal')
    expect(tail.beforeLine).toBe(n)
    expect(tail.afterLine).toBe(n + 2)
  })
})
