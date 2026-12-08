import { describe, expect, it } from 'vitest'
import { extractPlanMarkdown } from './plan-ingest'

const PLAN = `# 发布流水线改造

## 背景
当前发布流程全部手工，容易漏步骤；每次发版都要对照聊天记录回忆操作顺序，新人完全无法接手。

## 方案
1. 增加预检脚本，统一收集版本号、签名、截图与元数据
2. 接入签名服务并固化到 CI
3. 灰度发布开关与回滚预案写进同一份检查单

## 验收
- 任意一人按 README 可独立完成一次发版
`

describe('extractPlanMarkdown', () => {
  it('extracts markdown from a json output with a plan key', () => {
    const output = JSON.stringify({ ok: true, plan: PLAN })
    const hit = extractPlanMarkdown(undefined, output)
    expect(hit?.markdown).toBe(PLAN)
    expect(hit?.title).toBe('发布流水线改造')
  })

  it('extracts markdown from nested implementationPlan argument fields', () => {
    const args = { params: { implementationPlan: PLAN } }
    const hit = extractPlanMarkdown(args, '')
    expect(hit?.markdown).toBe(PLAN)
  })

  it('prefers keyed plan fields over longer noise strings', () => {
    const noise = `${PLAN}\n\n${'x'.repeat(400)}`
    const args = { plan: PLAN, transcript: noise }
    const hit = extractPlanMarkdown(args, '')
    // keyed hit wins by weight even though transcript is longer
    expect(hit?.markdown).toBe(PLAN)
  })

  it('accepts bare markdown output without json wrapping', () => {
    const hit = extractPlanMarkdown(undefined, PLAN)
    expect(hit?.markdown).toBe(PLAN)
  })

  it('returns undefined for short or unstructured output', () => {
    expect(extractPlanMarkdown(undefined, 'done')).toBeUndefined()
    expect(extractPlanMarkdown(undefined, 'x'.repeat(300))).toBeUndefined()
    expect(extractPlanMarkdown(undefined, '')).toBeUndefined()
  })

  it('returns undefined for json without markdown-ish content', () => {
    expect(extractPlanMarkdown(undefined, JSON.stringify({ ok: true, file: 'plan.md' }))).toBeUndefined()
  })

  it('does not treat long headings-less noise as a plan', () => {
    const prose = Array.from({ length: 30 }, (_, i) => `line ${i}`).join(' ')
    expect(extractPlanMarkdown(undefined, prose)).toBeUndefined()
  })

  it('truncates long heading titles out of the chip name source', () => {
    const longTitle = `# ${'很长的标题'.repeat(20)}\n\n## 方案\n- step\n\n${'content '.repeat(20)}`
    const hit = extractPlanMarkdown(undefined, longTitle)
    expect(hit?.title).toBeUndefined()
  })
})
