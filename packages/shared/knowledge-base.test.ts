import { describe, expect, it } from 'vitest'
import {
  composeKnowledgeReadme,
  knowledgeEntryMatches,
  knowledgeEntryScore,
  parseKnowledgeReadme,
  serializeKnowledgeFrontmatter,
} from './knowledge-base.js'

describe('parseKnowledgeReadme', () => {
  it('returns empty frontmatter when absent', () => {
    const { frontmatter, body } = parseKnowledgeReadme('# 标题\n正文')
    expect(frontmatter.tags).toEqual([])
    expect(frontmatter.summary).toBe('')
    expect(body).toBe('# 标题\n正文')
  })

  it('parses block-array tags and summary', () => {
    const raw = '---\ntags:\n  - 上架\n  - iOS\nsummary: App Store 上架清单\n---\n\n# 上架清单\n正文'
    const { frontmatter, body } = parseKnowledgeReadme(raw)
    expect(frontmatter.tags).toEqual(['上架', 'iOS'])
    expect(frontmatter.summary).toBe('App Store 上架清单')
    expect(body).toBe('# 上架清单\n正文')
  })

  it('parses inline-array tags', () => {
    const { frontmatter } = parseKnowledgeReadme('---\ntags: [alpha, "beta gamma"]\n---\nbody')
    expect(frontmatter.tags).toEqual(['alpha', 'beta gamma'])
  })

  it('keeps unknown flat keys in extra', () => {
    const { frontmatter } = parseKnowledgeReadme('---\nsource: /plan\nsummary: hi\n---\nx')
    expect(frontmatter.extra.source).toBe('/plan')
  })

  it('does not treat a mid-document --- as frontmatter', () => {
    const raw = 'intro\n---\ntags: [x]\n---\n'
    const { frontmatter } = parseKnowledgeReadme(raw)
    expect(frontmatter.tags).toEqual([])
  })
})

describe('serializeKnowledgeFrontmatter / composeKnowledgeReadme', () => {
  it('round-trips tags and summary', () => {
    const block = serializeKnowledgeFrontmatter({ tags: ['组件', '表单'], summary: '参数组件封装' })
    const raw = block + '# 组件\n用法'
    const { frontmatter, body } = parseKnowledgeReadme(raw)
    expect(frontmatter.tags).toEqual(['组件', '表单'])
    expect(frontmatter.summary).toBe('参数组件封装')
    expect(body).toBe('# 组件\n用法')
  })

  it('compose replaces existing frontmatter and preserves body', () => {
    const original = '---\ntags: [old]\n---\n\n# 正文\n保留我'
    const next = composeKnowledgeReadme(original, { tags: ['new'], summary: '' })
    expect(next).toContain('- new')
    expect(next).not.toContain('old')
    expect(next.endsWith('# 正文\n保留我')).toBe(true)
  })

  it('compose with empty meta drops the frontmatter block', () => {
    const next = composeKnowledgeReadme('---\nsummary: x\n---\n\nbody', {})
    expect(next.startsWith('---')).toBe(false)
    expect(next).toContain('body')
  })

  it('serialize returns empty string when meta is empty', () => {
    expect(serializeKnowledgeFrontmatter({})).toBe('')
  })

  it('quotes values containing colons', () => {
    const block = serializeKnowledgeFrontmatter({ summary: '比例: 16:9' })
    const { frontmatter } = parseKnowledgeReadme(block + 'x')
    expect(frontmatter.summary).toBe('比例: 16:9')
  })
})

describe('knowledgeEntryMatches / knowledgeEntryScore', () => {
  const entry = { folderName: 'App上架清单', tags: ['ios', '审核'], summary: '上架前准备事项' }

  it('empty query matches everything', () => {
    expect(knowledgeEntryMatches(entry, '  ')).toBe(true)
  })

  it('matches by folder name case-insensitively', () => {
    expect(knowledgeEntryMatches(entry, 'app上架')).toBe(true)
  })

  it('matches by tag and summary', () => {
    expect(knowledgeEntryMatches(entry, '审核')).toBe(true)
    expect(knowledgeEntryMatches(entry, '准备')).toBe(true)
    expect(knowledgeEntryMatches(entry, '安卓')).toBe(false)
  })

  it('ranks name matches above tag/summary matches', () => {
    expect(knowledgeEntryScore(entry, '上架清单')).toBeGreaterThan(knowledgeEntryScore(entry, '审核'))
    expect(knowledgeEntryScore(entry, '审核')).toBeGreaterThan(knowledgeEntryScore(entry, '准备'))
    expect(knowledgeEntryScore(entry, '不存在')).toBe(0)
  })
})
