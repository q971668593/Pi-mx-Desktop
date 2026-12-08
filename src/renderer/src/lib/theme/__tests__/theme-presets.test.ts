/**
 * T8.4 验收两侧：
 * 1. 非法主题被拒——validateThemePresetJson 对各类坏输入给出字段级错误；
 * 2. 预设画廊合并——generated 47 套（去撞名后 45）与手工 8 套并存、可查询、可选。
 */
import { describe, expect, it } from 'vitest'
import { validateThemePresetJson, presetVariantFromJson } from '@shared/theme-preset-schema'
import { presetsFor, presetVariant } from '../presets'
import { GENERATED_THEME_PRESETS } from '../preset-gallery.generated'

const VALID_PRESET = JSON.stringify({
  id: 'test-theme',
  name: 'Test Theme',
  variants: {
    light: { surface: '#ffffff', ink: '#111111', accent: '#0066ff', contrast: 45 },
    dark: { surface: '#111111', ink: '#eeeeee', accent: '#66aaff', contrast: 60 },
  },
})

describe('validateThemePresetJson（非法主题被拒）', () => {
  it('非 JSON 文本被拒', () => {
    const result = validateThemePresetJson('not json at all')
    expect(result.ok).toBe(false)
  })

  it('合法预设通过', () => {
    const result = validateThemePresetJson(VALID_PRESET)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.preset.id).toBe('test-theme')
  })

  it('缺 dark 变体被拒', () => {
    const broken = JSON.parse(VALID_PRESET)
    delete broken.variants.dark
    const result = validateThemePresetJson(JSON.stringify(broken))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors.join()).toMatch(/dark/)
  })

  it('非法颜色被拒并指出字段', () => {
    const broken = JSON.parse(VALID_PRESET)
    broken.variants.light.accent = 'red'
    const result = validateThemePresetJson(JSON.stringify(broken))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors.join()).toMatch(/accent/)
  })

  it('大写 id / 含空格 id 被拒', () => {
    const broken = JSON.parse(VALID_PRESET)
    broken.id = 'My Theme'
    expect(validateThemePresetJson(JSON.stringify(broken)).ok).toBe(false)
  })

  it('contrast 越界被拒', () => {
    const broken = JSON.parse(VALID_PRESET)
    broken.variants.light.contrast = 150
    expect(validateThemePresetJson(JSON.stringify(broken)).ok).toBe(false)
  })

  it('未知顶层字段被拒（strict）', () => {
    const broken = JSON.parse(VALID_PRESET)
    broken.maliciousScript = 'alert(1)'
    expect(validateThemePresetJson(JSON.stringify(broken)).ok).toBe(false)
  })
})

describe('presetVariantFromJson', () => {
  it('折叠出编辑器变体形状（字体为空、毛玻璃默认开）', () => {
    const result = validateThemePresetJson(VALID_PRESET)
    if (!result.ok) throw new Error('unreachable')
    const light = presetVariantFromJson(result.preset, 'light')
    expect(light).toMatchObject({
      preset: 'test-theme',
      accent: '#0066ff',
      surface: '#ffffff',
      ink: '#111111',
      contrast: 45,
      fontUi: null,
      fontCode: null,
      translucentSidebar: true,
    })
  })
})

describe('预设画廊合并（T8.4 generated 层）', () => {
  it('generated 至少 35 套进入可选列表', () => {
    expect(GENERATED_THEME_PRESETS.length).toBeGreaterThanOrEqual(35)
    expect(presetsFor('dark').length).toBeGreaterThanOrEqual(35)
  })

  it('手工调优版撞名优先：nord/catppuccin 解析到手工版', () => {
    const nord = presetVariant('nord', 'dark')
    expect(nord?.translucentSidebar).toBe(false) // 手工版调校特征
    const catppuccin = presetVariant('catppuccin', 'light')
    // 手工 catppuccin 带圆角/配色微调（generated 版一律无 radius/colors 调校）
    expect(catppuccin?.radius).toBeDefined()
    expect(catppuccin?.colors?.sidebar).toBeDefined()
  })

  it('generated 预设可按 id 查询并返回克隆（不改坏共享数据）', () => {
    const dracula = presetVariant('dracula', 'dark')
    expect(dracula).toMatchObject({ preset: 'dracula', accent: '#bd93f9' })
    const again = presetVariant('dracula', 'dark')
    expect(again).not.toBe(dracula) // structuredClone
    if (dracula) dracula.accent = '#000000'
    expect(presetVariant('dracula', 'dark')?.accent).toBe('#bd93f9')
  })

  it('presetVariant 对未知 id 返回 undefined', () => {
    expect(presetVariant('no-such-theme', 'dark')).toBeUndefined()
  })

  it('default 预设永远存在', () => {
    expect(presetsFor('light').some((p) => p.id === 'default')).toBe(true)
    expect(presetsFor('dark').some((p) => p.id === 'default')).toBe(true)
  })
})
