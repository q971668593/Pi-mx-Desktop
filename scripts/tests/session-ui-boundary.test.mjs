import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const PKG = join(root, 'packages', 'session-ui')
const SRC = join(PKG, 'src')

function walk(dir) {
  const out = []
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name)
    if (ent.isDirectory()) out.push(...walk(full))
    else if (/\.(ts|tsx)$/.test(ent.name)) out.push(full)
  }
  return out
}

/**
 * T9 包边界门禁：packages/session-ui 是可复用会话 UI 包，禁止回流依赖。
 * 违反任何一条 = 抽包失败的前兆，必须在合并前修掉。
 */
describe('packages/session-ui boundary contract (T9)', () => {
  const files = existsSync(SRC) ? walk(SRC) : []

  it('包骨架存在且有 src/index.ts', () => {
    assert.ok(existsSync(join(PKG, 'package.json')), 'packages/session-ui/package.json 缺失')
    assert.ok(existsSync(join(SRC, 'index.ts')), 'packages/session-ui/src/index.ts 缺失')
    assert.ok(files.length >= 5, 'src 下模块数异常')
  })

  it('包内模块不 import electron / src/main / src/renderer（纯逻辑层边界）', () => {
    const offenders = []
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      for (const bad of [/from\s+['"]electron['"]/, /from\s+['"][^'"]*src\/main/, /from\s+['"][^'"]*src\/renderer/, /from\s+['"]@renderer/]) {
        if (bad.test(text)) offenders.push(`${file}: ${bad}`)
      }
    }
    assert.deepEqual(offenders, [], offenders.join('\n'))
  })

  it('纯逻辑模块不 import react（组件迁入前）', () => {
    const pure = ['envelope.ts', 'format.ts', 'schema.ts', 'protocol.ts', 'chart-math.ts', 'gantt-math.ts', 'line-diff.ts']
    for (const name of pure) {
      const file = join(SRC, name)
      if (!existsSync(file)) continue
      const text = readFileSync(file, 'utf8')
      assert.ok(!/from\s+['"]react['"]/.test(text), `${name} 不应依赖 react`)
    }
  })

  it('renderer 薄壳只是 re-export（不许在壳里加新逻辑）', () => {
    const shells = [
      'src/renderer/src/features/ui-blocks/envelope.ts',
      'src/renderer/src/features/ui-blocks/format.ts',
      'src/renderer/src/features/ui-blocks/schema.ts',
      'src/renderer/src/features/ui-blocks/protocol.ts',
      'src/renderer/src/features/ui-blocks/components/chart-math.ts',
      'src/renderer/src/features/ui-blocks/components/gantt-math.ts',
      'src/renderer/src/features/ui-blocks/components/line-diff.ts',
      'src/renderer/src/components/icons/index.tsx',
    ]
    for (const shell of shells) {
      const full = join(root, shell)
      assert.ok(existsSync(full), `${shell} 薄壳缺失`)
      const text = readFileSync(full, 'utf8')
      const meaningful = text.split('\n').filter((l) => l.trim() && !l.trim().startsWith('//'))
      // 薄壳只允许 re-export/import 语句（icons 壳有 ~120 个命名导出，逐行校验语句形态而非计数）
      const isPureShell = meaningful.every((l) => /^(export|import)[\s;{*'"]/.test(l.trim()))
      assert.ok(isPureShell, `${shell} 薄壳必须只含 export/import 语句`)
      assert.ok(meaningful.length <= (shell.includes('components/icons') ? 130 : 2), `${shell} 薄壳里出现了额外逻辑：${meaningful.join(' | ')}`)
      assert.ok(shell.includes('components/icons') ? /@session-ui\/icons/.test(text) : /export \* from '@session-ui\//.test(text), `${shell} 薄壳必须 re-export @session-ui`)
    }
  })
})
