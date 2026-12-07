/**
 * 人设版本快照（吸收自 dsh-jailbreak-workflow 的「版本快照 / 差异对比 / 回切」）。
 *
 * 现状问题：改 persona 是原地覆盖，25 KB 的文本改完没得比、改坏了没得退。
 * 这里的做法和上游一致：
 *   - 快照按内容寻址（sha256 前 8 位命名 <versions>/<sha8>.md），同内容幂等，不会堆重复文件；
 *   - index.json 只记元信息（说明 / 时间 / 字数 / 当时生效的人设路径），正文永远在 md 里；
 *   - 回切前先把当前内容自动存一版，回切本身也可撤销。
 *
 * 目录布局：
 *   <agentDir>/purge/versions/index.json
 *   <agentDir>/purge/versions/<sha8>.md
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { PurgeRestoreResult, PurgeVersionEntry, PurgeVersionState } from '@shared/purge-versions'
import { resolveActiveAgentDir } from '../agent-dir'
import { getPurgeState, purgePaths } from './controller'

/** 最多保留多少个快照；超出按保存时间淘汰最旧的（正文一并删）。 */
export const PURGE_VERSION_LIMIT = 50
const VERSION_ID_RE = /^[0-9a-f]{8}$/
const NOTE_MAX = 200

export type { PurgeRestoreResult, PurgeVersionEntry, PurgeVersionState }

interface VersionIndex {
  versions: Omit<PurgeVersionEntry, 'file'>[]
}

export function purgeVersionsDir(agentDir: string = resolveActiveAgentDir()): string {
  return join(purgePaths(agentDir).purgeDir, 'versions')
}

export function sha8(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 8)
}

function indexPath(agentDir: string): string {
  return join(purgeVersionsDir(agentDir), 'index.json')
}

function readIndex(agentDir: string): VersionIndex {
  const file = indexPath(agentDir)
  try {
    if (!existsSync(file)) return { versions: [] }
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<VersionIndex>
    const list = Array.isArray(raw.versions) ? raw.versions : []
    const versions = list
      .filter((v): v is Omit<PurgeVersionEntry, 'file'> => {
        if (!v || typeof v !== 'object') return false
        const rec = v as Record<string, unknown>
        return typeof rec.id === 'string' && VERSION_ID_RE.test(rec.id)
      })
      .map((v) => ({
        id: v.id,
        chars: Number.isFinite(v.chars) ? Math.max(0, Math.round(v.chars)) : 0,
        note: typeof v.note === 'string' ? v.note.slice(0, NOTE_MAX) : '',
        createdAt: typeof v.createdAt === 'string' ? v.createdAt : new Date(0).toISOString(),
        personaFile: typeof v.personaFile === 'string' ? v.personaFile : '',
      }))
    return { versions }
  } catch {
    return { versions: [] }
  }
}

function writeIndex(agentDir: string, index: VersionIndex): void {
  mkdirSync(purgeVersionsDir(agentDir), { recursive: true })
  writeFileSync(indexPath(agentDir), `${JSON.stringify(index, null, 2)}\n`, 'utf8')
}

function versionFile(agentDir: string, id: string): string {
  return join(purgeVersionsDir(agentDir), `${id}.md`)
}

function currentPersona(agentDir: string): { file: string; text: string; exists: boolean } {
  const state = getPurgeState({ agentDir })
  const file = state.personaFile
  try {
    if (existsSync(file)) return { file, text: readFileSync(file, 'utf8'), exists: true }
  } catch {
    /* 读不动当空 */
  }
  return { file, text: '', exists: false }
}

/** 当前生效人设的快照列表（按保存时间倒序，删掉磁盘上已丢失的条目）。 */
export function listPurgeVersions(options?: { agentDir?: string }): PurgeVersionState {
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const dir = purgeVersionsDir(agentDir)
  const cur = currentPersona(agentDir)
  const currentId = cur.exists ? sha8(cur.text) : ''
  const index = readIndex(agentDir)
  const alive: Omit<PurgeVersionEntry, 'file'>[] = []
  let dropped = false
  for (const v of index.versions) {
    if (existsSync(versionFile(agentDir, v.id))) alive.push(v)
    else dropped = true
  }
  if (dropped) writeIndex(agentDir, { versions: alive })
  const versions = alive
    .map((v) => ({ ...v, file: versionFile(agentDir, v.id), isCurrent: v.id === currentId }))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
  return {
    dir,
    currentId,
    currentChars: cur.exists ? cur.text.trim().length : 0,
    personaFile: cur.file,
    personaExists: cur.exists,
    versions,
  }
}

function readVersionText(agentDir: string, id: string): string {
  const file = versionFile(agentDir, id)
  if (!existsSync(file)) throw new Error(`快照 ${id} 不存在`)
  return readFileSync(file, 'utf8')
}

/** 当前生效人设的正文（设置页「对比当前」用；路径逻辑仍只在主进程一处）。 */
export function readCurrentPersonaText(options?: { agentDir?: string }): { file: string; text: string; exists: boolean } {
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  return currentPersona(agentDir)
}

/** 多个快照的正文（对比用：渲染层算 diff，主进程只给文本）。 */
export function readPurgeVersions(ids: string[], options?: { agentDir?: string }): Record<string, string> {
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const out: Record<string, string> = {}
  for (const raw of ids) {
    const id = String(raw ?? '').trim()
    if (!VERSION_ID_RE.test(id)) continue
    try {
      out[id] = readVersionText(agentDir, id)
    } catch {
      /* 缺失的 id 不出现在结果里，渲染层据此提示 */
    }
  }
  return out
}

/**
 * 把当前生效人设存一份快照。
 * 同内容（同 id）再存只更新说明与时间，不产生新文件。
 */
export function savePurgeVersion(note: string, options?: { agentDir?: string }): PurgeVersionState {
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const cur = currentPersona(agentDir)
  if (!cur.exists || !cur.text.trim()) throw new Error('当前没有可保存的人设内容')
  const id = sha8(cur.text)
  mkdirSync(purgeVersionsDir(agentDir), { recursive: true })
  const file = versionFile(agentDir, id)
  if (!existsSync(file)) writeFileSync(file, cur.text, 'utf8')
  const index = readIndex(agentDir)
  const cleaned = String(note ?? '').trim().slice(0, NOTE_MAX)
  const entry = {
    id,
    chars: cur.text.trim().length,
    note: cleaned,
    createdAt: new Date().toISOString(),
    personaFile: cur.file,
  }
  const rest = index.versions.filter((v) => v.id !== id)
  const next = [entry, ...rest]
  // 淘汰超限的最旧快照（正文一并删，避免目录无限长）
  const kept = next.slice(0, PURGE_VERSION_LIMIT)
  for (const v of next.slice(PURGE_VERSION_LIMIT)) {
    try {
      rmSync(versionFile(agentDir, v.id), { force: true })
    } catch {
      /* 删不掉就留着，不影响列表正确性 */
    }
  }
  writeIndex(agentDir, { versions: kept })
  return listPurgeVersions({ agentDir })
}

/**
 * 回切到某个快照。
 * 顺序很重要：先把「当前内容」存一版（说明写「回切前自动保存」），再覆盖 ——
 * 这样回切本身也可以再退回来，不会因为点错而丢掉当前版本。
 */
export function restorePurgeVersion(
  id: string,
  options?: { agentDir?: string },
): PurgeRestoreResult {
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const target = String(id ?? '').trim()
  if (!VERSION_ID_RE.test(target)) throw new Error('快照 id 不合法')
  const text = readVersionText(agentDir, target)

  let autoSavedId = ''
  const cur = currentPersona(agentDir)
  if (cur.exists && cur.text.trim() && sha8(cur.text) !== target) {
    savePurgeVersion('回切前自动保存', { agentDir })
    autoSavedId = sha8(cur.text)
  }

  const personaFile = cur.file
  mkdirSync(dirname(personaFile), { recursive: true })
  writeFileSync(personaFile, text, 'utf8')
  return { state: listPurgeVersions({ agentDir }), autoSavedId, targetId: target }
}
