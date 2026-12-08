/** diff 组件 fixture：行级对比的关键状态维度。 */
export const DIFF_ROW_FIXTURES = {
  /** 常规：修改+新增+删除混合 */
  mixed: {
    before: ['line one', 'line two', 'line three', 'line four'].join('\n'),
    after: ['line one', 'line two changed', 'line three', 'line four', 'line five new'].join('\n'),
  },
  /** 空 before：纯新增 */
  pureInsert: { before: '', after: 'alpha\nbeta\ngamma' },
  /** 空 after：纯删除 */
  pureDelete: { before: 'alpha\nbeta\ngamma', after: '' },
  /** 超限降级：超过 MAX_COMBINED 的输入必须退化为全删全增而不是挂掉 */
  oversized: {
    before: Array.from({ length: 3200 }, (_, i) => `before-${i}`).join('\n'),
    after: Array.from({ length: 3200 }, (_, i) => `after-${i}`).join('\n'),
  },
} as const
