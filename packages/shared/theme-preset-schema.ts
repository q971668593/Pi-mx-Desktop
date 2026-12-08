/**
 * T8.4 主题预设 JSON 的 Schema 校验器（zod）。
 * 同一形状管两条路径：
 * 1. 生成期——scripts/themes/build-themes.mjs 转换产物入库前校验；
 * 2. 运行期——用户在主题编辑器粘贴整份预设 JSON 导入时校验（非法即拒）。
 *
 * 形状是「本仓库的派生种子格式」，不是 opencode 原格式：opencode 的
 * seeds/palette/overrides 在转换管线里已经折成 surface/ink/accent/对比度四粒种子。
 */
import { z } from 'zod'

const HEX_COLOR = /^#[0-9a-f]{6}$/i
const SLUG = /^[a-z0-9-]+$/

const variantSchema = z
  .object({
    surface: z.string().regex(HEX_COLOR, 'surface 必须是 #rrggbb'),
    ink: z.string().regex(HEX_COLOR, 'ink 必须是 #rrggbb'),
    accent: z.string().regex(HEX_COLOR, 'accent 必须是 #rrggbb'),
    contrast: z.number().min(0).max(100),
    diffAdded: z.string().regex(HEX_COLOR).optional(),
    diffRemoved: z.string().regex(HEX_COLOR).optional(),
  })
  .strict()

export const themePresetJsonSchema = z
  .object({
    $schema: z.string().optional(),
    id: z.string().regex(SLUG, 'id 必须是小写 slug（a-z0-9-）'),
    name: z.string().min(1).max(60),
    license: z.string().optional(),
    variants: z
      .object({
        light: variantSchema,
        dark: variantSchema,
      })
      .strict(),
    discarded: z.array(z.string()).optional(),
  })
  .strict()

export type ThemePresetJson = z.infer<typeof themePresetJsonSchema>

export type ThemePresetValidation =
  | { ok: true; preset: ThemePresetJson }
  | { ok: false; errors: string[] }

/** 解析并校验一份预设 JSON 文本；任何一步失败都给出可读的字段级错误。 */
export function validateThemePresetJson(text: string): ThemePresetValidation {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, errors: ['不是合法 JSON'] }
  }
  const parsed = themePresetJsonSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    }
  }
  return { ok: true, preset: parsed.data }
}

/** 把校验通过的预设 JSON 折成编辑器变体（补上 ThemeVariant 的固定字段）。 */
export function presetVariantFromJson(
  preset: ThemePresetJson,
  variant: 'light' | 'dark',
): {
  preset: string
  accent: string
  surface: string
  ink: string
  contrast: number
  fontUi: null
  fontCode: null
  translucentSidebar: boolean
  diffAdded?: string
  diffRemoved?: string
} | null {
  const v = preset.variants[variant]
  if (!v) return null
  return {
    preset: preset.id,
    accent: v.accent,
    surface: v.surface,
    ink: v.ink,
    contrast: v.contrast,
    fontUi: null,
    fontCode: null,
    translucentSidebar: true,
    ...(v.diffAdded ? { diffAdded: v.diffAdded } : {}),
    ...(v.diffRemoved ? { diffRemoved: v.diffRemoved } : {}),
  }
}
