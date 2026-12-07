import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getAppPath: () => process.cwd(),
    isPackaged: false,
    get resourcesPath() {
      return join(process.cwd(), 'resources')
    },
  },
}))

vi.mock('../agent-dir', () => ({
  resolveActiveAgentDir: () => join(process.cwd(), '.tmp-agent-dir'),
}))

import { purgePaths } from './controller'
import {
  PURGE_VERSION_LIMIT,
  listPurgeVersions,
  purgeVersionsDir,
  readPurgeVersions,
  restorePurgeVersion,
  savePurgeVersion,
  sha8,
} from './versions'

const tempRoots: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

/** 造一个 agent 目录 + 当前人设文件（走 personaId 空 → 默认位置 purge/persona.md）。 */
function makeAgent(persona?: string): { agentDir: string; personaFile: string } {
  const agentDir = makeTempDir('pi-purge-ver-')
  const personaFile = purgePaths(agentDir).personaFile
  mkdirSync(dirname(personaFile), { recursive: true })
  if (persona !== undefined) {
    writeFileSync(personaFile, persona, 'utf8')
  }
  return { agentDir, personaFile }
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('purge 人设版本快照', () => {
  it('保存快照：按内容寻址命名，并记元信息', () => {
    const { agentDir, personaFile } = makeAgent('PERSONA_A\n')
    const state = savePurgeVersion('第一版', { agentDir })

    expect(state.currentId).toBe(sha8('PERSONA_A\n'))
    expect(state.versions).toHaveLength(1)
    const [entry] = state.versions
    expect(entry.id).toBe(state.currentId)
    expect(entry.file).toBe(join(purgeVersionsDir(agentDir), `${entry.id}.md`))
    expect(entry.note).toBe('第一版')
    expect(entry.chars).toBe('PERSONA_A'.length)
    expect(entry.personaFile).toBe(personaFile)
    expect(entry.isCurrent).toBe(true)
    expect(readFileSync(entry.file, 'utf8')).toBe('PERSONA_A\n')
  })

  it('同内容再存不新增条目，只更新说明和时间', () => {
    const { agentDir } = makeAgent('PERSONA_A\n')
    savePurgeVersion('旧说明', { agentDir })
    const again = savePurgeVersion('新说明', { agentDir })

    expect(again.versions).toHaveLength(1)
    expect(again.versions[0]?.note).toBe('新说明')
  })

  it('人设变了：旧快照不再是 current，新内容没有快照时 currentId 指向新内容', () => {
    const { agentDir, personaFile } = makeAgent('PERSONA_A\n')
    savePurgeVersion('A', { agentDir })
    writeFileSync(personaFile, 'PERSONA_B\n', 'utf8')

    const state = listPurgeVersions({ agentDir })
    expect(state.currentId).toBe(sha8('PERSONA_B\n'))
    expect(state.versions).toHaveLength(1)
    expect(state.versions[0]?.isCurrent).toBe(false)
  })

  it('没有内容时保存直接报错', () => {
    const { agentDir } = makeAgent()
    expect(() => savePurgeVersion('空', { agentDir })).toThrow('当前没有可保存的人设内容')
  })

  it('回切：先把当前内容自动存一版，再写回目标快照', () => {
    const { agentDir, personaFile } = makeAgent('PERSONA_A\n')
    const first = savePurgeVersion('A', { agentDir })
    const targetId = first.versions[0]!.id

    writeFileSync(personaFile, 'PERSONA_B\n', 'utf8')
    const result = restorePurgeVersion(targetId, { agentDir })

    expect(readFileSync(personaFile, 'utf8')).toBe('PERSONA_A\n')
    expect(result.targetId).toBe(targetId)
    // 回切前的 B 被自动存档，回切也能再退回来
    expect(result.autoSavedId).toBe(sha8('PERSONA_B\n'))
    const ids = result.state.versions.map((v) => v.id)
    expect(ids).toContain(targetId)
    expect(ids).toContain(result.autoSavedId)
    expect(result.state.versions.find((v) => v.id === targetId)?.isCurrent).toBe(true)
    const auto = result.state.versions.find((v) => v.id === result.autoSavedId)
    expect(auto?.note).toBe('回切前自动保存')
    expect(readFileSync(auto!.file, 'utf8')).toBe('PERSONA_B\n')
  })

  it('回切到当前内容不产生多余的自动存档', () => {
    const { agentDir } = makeAgent('PERSONA_A\n')
    const saved = savePurgeVersion('A', { agentDir })
    const result = restorePurgeVersion(saved.versions[0]!.id, { agentDir })
    expect(result.autoSavedId).toBe('')
    expect(result.state.versions).toHaveLength(1)
  })

  it('非法 id 一律拒绝，不落盘也不回切', () => {
    const { agentDir, personaFile } = makeAgent('PERSONA_A\n')
    expect(() => restorePurgeVersion('../../etc/passwd', { agentDir })).toThrow('快照 id 不合法')
    expect(() => restorePurgeVersion('ZZZZZZZZ', { agentDir })).toThrow('快照 id 不合法')
    expect(readFileSync(personaFile, 'utf8')).toBe('PERSONA_A\n')
    expect(readPurgeVersions(['../../etc', 'ok-not-hex'], { agentDir })).toEqual({})
  })

  it('读正文：合法 id 返回原文，缺失的 id 不出现', () => {
    const { agentDir } = makeAgent('PERSONA_A\n')
    const saved = savePurgeVersion('A', { agentDir })
    const id = saved.versions[0]!.id
    const texts = readPurgeVersions([id, 'deadbeef'], { agentDir })
    expect(texts[id]).toBe('PERSONA_A\n')
    expect(texts.deadbeef).toBeUndefined()
  })

  it(`超过 ${PURGE_VERSION_LIMIT} 份时淘汰最旧的（正文一并删）`, () => {
    const { agentDir, personaFile } = makeAgent('v0\n')
    const files: string[] = []
    for (let i = 0; i < PURGE_VERSION_LIMIT + 3; i += 1) {
      writeFileSync(personaFile, `v${i}\n`, 'utf8')
      const state = savePurgeVersion(`第 ${i} 版`, { agentDir })
      files[i] = join(purgeVersionsDir(agentDir), `${state.versions[0]!.id}.md`)
    }
    const state = listPurgeVersions({ agentDir })
    expect(state.versions).toHaveLength(PURGE_VERSION_LIMIT)
    // 最新的一定在，最旧的三份正文应已删除
    expect(state.versions[0]?.note).toBe(`第 ${PURGE_VERSION_LIMIT + 2} 版`)
    expect(readPurgeVersions([sha8('v0\n')], { agentDir })).toEqual({})
  })
})
