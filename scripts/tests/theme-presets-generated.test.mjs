import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()

/** 与 packages/shared/theme-preset-schema.ts 同步的轻量形状校验（node:test 不跑 TS）。 */
function validateShape(json, label) {
  const hex = /^#[0-9a-f]{6}$/i
  assert.match(json.id, /^[a-z0-9-]+$/, `${label}: id 必须是小写 slug`)
  assert.ok(json.name && json.name.length <= 60, `${label}: name 缺失或过长`)
  for (const key of ['light', 'dark']) {
    const v = json.variants?.[key]
    assert.ok(v, `${label}: 缺 variants.${key}`)
    for (const field of ['surface', 'ink', 'accent']) {
      assert.match(v[field] || '', hex, `${label}: ${key}.${field} 必须是 #rrggbb`)
    }
    assert.ok(typeof v.contrast === 'number' && v.contrast >= 0 && v.contrast <= 100, `${label}: ${key}.contrast 越界`)
    if (v.diffAdded) assert.match(v.diffAdded, hex, `${label}: ${key}.diffAdded 必须是 #rrggbb`)
    if (v.diffRemoved) assert.match(v.diffRemoved, hex, `${label}: ${key}.diffRemoved 必须是 #rrggbb`)
  }
}

describe('theme presets generated contract (T8.4)', () => {
  const presetDir = join(root, 'themes', 'presets')
  const jsonFiles = readdirSync(presetDir).filter((f) => f.endsWith('.json') && f !== 'manifest.json')

  it('presets 目录至少 35 套（T8 验收口径）', () => {
    assert.ok(jsonFiles.length >= 35, `只有 ${jsonFiles.length} 套，低于验收线 35`)
  })

  it('每份预设 JSON 符合派生种子形状', () => {
    for (const file of jsonFiles) {
      validateShape(JSON.parse(readFileSync(join(presetDir, file), 'utf8')), file)
    }
  })

  it('generated TS 与 presets JSON 零漂移（改了 JSON 必须重跑 build-themes.mjs）', () => {
    const generated = readFileSync(join(root, 'src/renderer/src/lib/theme/preset-gallery.generated.ts'), 'utf8')
    for (const file of jsonFiles) {
      const json = JSON.parse(readFileSync(join(presetDir, file), 'utf8'))
      const embedded = '  ' + JSON.stringify(json) + ','
      assert.ok(
        generated.includes(embedded),
        `preset-gallery.generated.ts 缺少 ${json.id} 的当前内容——themes/presets/${file} 有改动；请重跑 node scripts/themes/build-themes.mjs`,
      )
    }
    // 反向：generated 里的 id 集合 == 目录里的 id 集合（删了 JSON 也必须重跑）
    const dirIds = new Set(jsonFiles.map((f) => f.replace(/\.json$/, '')))
    const genIds = [...generated.matchAll(/"id":"([a-z0-9-]+)"/g)].map((m) => m[1])
    assert.equal(genIds.length, dirIds.size, `generated 含 ${genIds.length} 套、目录 ${dirIds.size} 套——请重跑生成器`)
    for (const id of genIds) assert.ok(dirIds.has(id), `generated 里的 ${id} 在 themes/presets 中不存在`)
  })

  it('manifest.json 与目录一致', () => {
    const manifest = JSON.parse(readFileSync(join(presetDir, 'manifest.json'), 'utf8'))
    assert.equal(manifest.themes.length, jsonFiles.length)
    for (const entry of manifest.themes) {
      assert.ok(jsonFiles.includes(`${entry.id}.json`), `manifest 里的 ${entry.id} 没有对应文件`)
    }
  })
})
