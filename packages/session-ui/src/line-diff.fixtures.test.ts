/**
 * T9 fixture 渲染回归第一层：line-diff 行模型对 fixture 输入的输出快照。
 * DOM 快照阶段在组件迁入后进行；行模型是 diff 渲染的骨架数据，先行锁定。
 */
import { describe, expect, it } from 'vitest'
import { buildDiffRows } from './line-diff'
import { DIFF_ROW_FIXTURES } from '../fixtures/diff-rows.fixture'

describe('line-diff fixture regression (T9)', () => {
  for (const [name, fixture] of Object.entries(DIFF_ROW_FIXTURES)) {
    it(`fixture: ${name}`, () => {
      const model = buildDiffRows(fixture.before, fixture.after)
      // 行模型形状 + 增删计数全量快照：改了渲染骨架就必须 review 这个 diff
      expect(model.rows.map((row) => row.kind)).toMatchSnapshot()
      expect({ added: model.added, removed: model.removed }).toMatchSnapshot()
    })
  }

  it('oversized 输入退化为全删全增（不挂掉）', () => {
    const { before, after } = DIFF_ROW_FIXTURES.oversized
    const model = buildDiffRows(before, after)
    const kinds = new Set(model.rows.map((row) => row.kind))
    expect(kinds.has('context')).toBe(false)
    expect(model.rows.length).toBe(6400)
  })
})
