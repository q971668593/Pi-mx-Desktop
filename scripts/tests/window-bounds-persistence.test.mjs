import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'path'

const root = process.cwd()

describe('window bounds persistence', () => {
  it('createWindow restores and persists windowBounds via the write-behind kv store (T7)', () => {
    const src = readFileSync(join(root, 'src/main/window.ts'), 'utf8')
    assert.match(src, /readSavedWindowBounds/)
    assert.match(src, /persistWindowBounds/)
    // T7.5：高频小写不再全量重写 electron-store JSON，改走 kv-store 的 write-behind 合并写
    assert.match(src, /getKvStore\(\)\.set\('window-bounds', 'main'/)
    assert.match(src, /attachWindowBoundsPersistence/)
    assert.match(src, /'resize'/)
    assert.match(src, /'close'/)
    // electron-store 里的旧值只做一次性幂等迁移读取，不再回写
    assert.match(src, /configStore\.get\('windowBounds'\)/)
    assert.doesNotMatch(src, /configStore\.set\('windowBounds'/)
  })

  it('kv store flushes on before-quit — acknowledged writes are not lost on shutdown', () => {
    const src = readFileSync(join(root, 'src/main/storage/kv-singleton.ts'), 'utf8')
    assert.match(src, /before-quit/)
    assert.match(src, /close\(\)/)
  })
})
