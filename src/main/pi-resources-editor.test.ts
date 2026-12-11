/**
 * pi-resources-editor 扫描健壮性回归：
 * SKILL.md / .md 读取失败（坏 symlink、权限拒绝、竞态删除）必须跳过该条目，
 * 不能中断整轮扫描——否则用户目录里一个坏条目会让 skills 列表整体空白。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))
vi.mock('./config-store', () => ({ configStore: { get: () => undefined } }))
vi.mock('./wsl/runtime-config', () => ({ getAgentRuntimeConfig: () => ({ mode: 'host', distro: null }) }))

import { listSkillsOnDisk } from './pi-resources-editor'

describe('listSkillsOnDisk resilience', () => {
  let root = ''
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pi-res-scan-'))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('keeps scanning when one SKILL.md entry cannot be read', () => {
    const skills = join(root, '.pi', 'skills')
    // 坏条目：SKILL.md 存在但内容不是合法 utf-8 不至于抛，改成——
    // 真正会抛的场景：目录在 existsSync 与 readFileSync 之间被替换。
    // 这里用一个无法读取的 SKILL.md（Windows 上 chmod 不可靠），
    // 用「目录名为 skill 但 SKILL.md 是目录」制造 readFileSync EISDIR。
    mkdirSync(join(skills, 'bad-skill', 'SKILL.md'), { recursive: true })
    mkdirSync(join(skills, 'good-skill'), { recursive: true })
    writeFileSync(
      join(skills, 'good-skill', 'SKILL.md'),
      '---\nname: good\ndescription: survive\n---\nbody\n',
    )

    let rows: ReturnType<typeof listSkillsOnDisk> = []
    expect(() => {
      rows = listSkillsOnDisk(root)
    }).not.toThrow()
    expect(rows.some((r) => r.name === 'good')).toBe(true)
    expect(rows.some((r) => r.path.includes('bad-skill'))).toBe(false)
  })
})
