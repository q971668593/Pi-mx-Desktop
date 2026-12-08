/**
 * 破甲开关（purge）—— 桌面端设置页与 pi-app-purge 扩展之间的唯一中介。
 *
 * 分工：
 *   - 本模块（主进程）负责「装」和「写」：把安装包里带的扩展复制到 agent 目录，
 *     把设置页的开关写成 <agentDir>/purge/config.json。
 *   - 扩展（resources/purge/pi-app-purge.ts，跑在 pi 里）负责「读」：每轮请求前
 *     stat 一次 config.json，变了就重读，所以拨开关对当前会话的下一句话立刻生效。
 *
 * 不 patch pi、不改 node_modules；删掉 extensions/pi-app-purge.ts 就恢复原样。
 */
import { app } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { resolveActiveAgentDir } from '../agent-dir'

export type PurgeMode = 'strict' | 'replace' | 'append'

/** 上游 4 种思考引导（合并自上游 v0.8.x purge-transforms/thinking-guidance）。 */
export type PurgeThinking = 'anchor' | 'tool_cot' | 'suppress' | 'off'

/** 注入强度档位：max/standard/light 是预设；custom = 模式/引导/示范各自手调。 */
export type PurgeStrength = 'max' | 'standard' | 'light' | 'custom'

export interface PurgeConfig {
  enabled: boolean
  mode: PurgeMode
  /** 人设文件绝对路径；空 = 由 personaId/模板/默认位置决定 */
  source: string
  /** 模板/人设槽 id（personas/<id>.md）；空 = default 模板或经典 persona.md */
  personaId: string
  /** 思考引导；缺省 anchor（上游映射见合并报告） */
  thinking: PurgeThinking
  /** primer 首轮示范（persona 内 <!-- primer:xx --> 块）；缺省开 */
  primer: boolean
  /** 强度档位；非空时压过 mode/thinking/primer 散装值（扩展层同规则） */
  strength: PurgeStrength | ''
}

/** 按会话覆写（sessions.json）：只写想覆盖的字段，其余回落全局。
 * strength 只认 max/standard/light 三档预设；会话没写（或 custom/空）= 跟全局走。 */
export interface PurgeSessionOverride {
  enabled?: boolean
  mode?: PurgeMode
  personaId?: string
  strength?: PurgeStrength
}

export interface PurgeState extends PurgeConfig {
  configFile: string
  extensionFile: string
  extensionInstalled: boolean
  personaFile: string
  personaExists: boolean
  personaChars: number
  /** persona 文件里是否带 primer 示范块 */
  personaHasPrimer: boolean
  /** 模板目录（personas/）与其中的模板 id 列表 */
  templatesDir: string
  templates: string[]
  /** 已写覆写的会话数量（详情走 purge.listSessions） */
  sessionOverrideCount: number
  /** 安装包里是否带了人设（没带就只能手动指定 source 或导入） */
  bundledPersona: boolean
  /** 实际找到的安装包人设文件；没找到是空串 */
  bundledPersonaFile: string
  /** 首选查找目录（安装包资源目录），用来解释「为什么会找不到」 */
  bundledDir: string
  error?: string
}

const EXTENSION_FILE = 'pi-app-purge.ts'
const DEFAULT_CONFIG: PurgeConfig = {
  enabled: false,
  mode: 'strict',
  source: '',
  personaId: '',
  thinking: 'anchor',
  primer: true,
  strength: '',
}

const VALID_THINKING: readonly string[] = ['anchor', 'tool_cot', 'suppress', 'off']
const VALID_STRENGTH: readonly string[] = ['max', 'standard', 'light', 'custom']
const VALID_MODE: readonly string[] = ['strict', 'replace', 'append']
const PERSONA_ID_RE = /^[\w-]{1,64}$/

/** 安装包内的资源目录：打包后是 process.resourcesPath/purge，开发时是仓库 resources/purge。 */
export function bundledPurgeDir(appPath: string, resourcesPath: string, packaged: boolean): string {
  return packaged ? join(resourcesPath, 'purge') : join(appPath, 'resources', 'purge')
}

/**
 * 安装包内人设的查找顺序。
 *
 * 正常情况下只有第一个（resources/purge）。后面几个是「机器上找不到时自己救回来」的口子：
 * 把 persona.md 放到 exe 旁边（或 exe 旁的 purge/、resources/purge/）再点「重新安装」，
 * 就能在不重装、不重打包的情况下补上人设 —— 老安装包没带人设的情况也能救。
 */
export function bundledPurgeCandidates(appPath: string, resourcesPath: string, executablePath: string, packaged: boolean): string[] {
  const dir = dirname(executablePath)
  return [
    bundledPurgeDir(appPath, resourcesPath, packaged),
    join(dir, 'purge'),
    join(dir, 'resources', 'purge'),
    dir,
  ]
}

function currentBundledCandidates(): string[] {
  return bundledPurgeCandidates(app.getAppPath(), process.resourcesPath, process.execPath, app.isPackaged)
}

function firstDirWith(candidates: readonly string[], file: string): string | null {
  for (const dir of candidates) {
    try {
      if (existsSync(join(dir, file))) return dir
    } catch {
      /* 无权限/路径异常：继续看下一个候选 */
    }
  }
  return null
}

export function purgePaths(agentDir: string = resolveActiveAgentDir()): {
  extensionFile: string
  configFile: string
  personaFile: string
  purgeDir: string
  /** 按会话覆写表（扩展每轮请求前读） */
  sessionsFile: string
  /** 模板/人设槽目录：personas/<id>.md */
  personasDir: string
} {
  const purgeDir = join(agentDir, 'purge')
  return {
    purgeDir,
    extensionFile: join(agentDir, 'extensions', EXTENSION_FILE),
    configFile: join(purgeDir, 'config.json'),
    personaFile: join(purgeDir, 'persona.md'),
    sessionsFile: join(purgeDir, 'sessions.json'),
    personasDir: join(purgeDir, 'personas'),
  }
}

/** 人设解析顺序（与扩展完全一致）：显式 source > personaId 模板 > default 模板 > 经典 persona.md。 */
export function resolvePersonaFile(config: PurgeConfig, agentDir: string = resolveActiveAgentDir()): string {
  const paths = purgePaths(agentDir)
  if (config.source.trim()) return config.source.trim()
  const id = config.personaId.trim()
  if (id && id !== 'default' && PERSONA_ID_RE.test(id)) {
    const named = join(paths.personasDir, `${id}.md`)
    if (existsSync(named)) return named
  }
  const fallback = join(paths.personasDir, 'default.md')
  if (existsSync(fallback)) return fallback
  return paths.personaFile
}

/** 模板 id 清单（去掉 .md 后缀；忽略 README/说明文件）。 */
export function listPersonaTemplates(agentDir: string = resolveActiveAgentDir()): string[] {
  const dir = purgePaths(agentDir).personasDir
  try {
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((f) => f.endsWith('.md') && !/^readme/i.test(f))
      .map((f) => f.replace(/\.md$/, ''))
      .filter((id) => PERSONA_ID_RE.test(id))
      .sort()
  } catch {
    return []
  }
}

function readSessionsFile(file: string): Record<string, PurgeSessionOverride> {
  try {
    if (!existsSync(file)) return {}
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    const out: Record<string, PurgeSessionOverride> = {}
    for (const [k, v] of Object.entries(raw)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue
      const rec = v as Record<string, unknown>
      const o: PurgeSessionOverride = {}
      if (rec.enabled === true || rec.enabled === false) o.enabled = rec.enabled
      if (VALID_MODE.includes(String(rec.mode))) o.mode = rec.mode as PurgeMode
      if (typeof rec.personaId === 'string' && rec.personaId.trim()) o.personaId = rec.personaId.trim()
      if (rec.strength === 'max' || rec.strength === 'standard' || rec.strength === 'light') {
        o.strength = rec.strength as PurgeStrength
      }
      if (o.enabled !== undefined || o.mode || o.personaId || o.strength) out[k] = o
    }
    return out
  } catch {
    return {}
  }
}

function writeSessionsFile(file: string, map: Record<string, PurgeSessionOverride>): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(map, null, 2)}\n`, 'utf8')
}

function normSessionKey(file: string): string {
  return normalize(String(file ?? '').trim()).replace(/\\/g, '/').toLowerCase()
}

/** 读取全体会话覆写（key 已归一化为小写正斜杠路径）。 */
export function listPurgeSessions(options?: { agentDir?: string }): Record<string, PurgeSessionOverride> {
  return readSessionsFile(purgePaths(options?.agentDir ?? resolveActiveAgentDir()).sessionsFile)
}

/**
 * 写/删某个会话的覆写。
 * - patch.clear === true：显式删除条目（回到继承全局）——设置页「清空全部」走这条路。
 * - 否则写覆写：enabled:false 是「本会话显式停用」语义（pi-app-purge 扩展识别它，
 *   优先级高于全局开启）。
 */
export function setPurgeSession(
  sessionFile: string,
  patch: { enabled: boolean; mode?: string; personaId?: string; strength?: string; clear?: boolean },
  options?: { agentDir?: string },
): Record<string, PurgeSessionOverride> {
  const key = normSessionKey(sessionFile)
  if (!key) return listPurgeSessions(options)
  const paths = purgePaths(options?.agentDir ?? resolveActiveAgentDir())
  const map = readSessionsFile(paths.sessionsFile)
  if (patch.clear === true) {
    delete map[key]
  } else {
    const entry: PurgeSessionOverride = { ...(map[key] ?? {}), enabled: patch.enabled === true }
    if (VALID_MODE.includes(String(patch.mode))) entry.mode = patch.mode as PurgeMode
    if (typeof patch.personaId === 'string' && patch.personaId.trim() && PERSONA_ID_RE.test(patch.personaId.trim())) {
      entry.personaId = patch.personaId.trim()
    }
    // 会话强度只认三档预设；传空/custom = 删掉会话强度（回落全局）。
    if (patch.strength === 'max' || patch.strength === 'standard' || patch.strength === 'light') {
      entry.strength = patch.strength
    } else if (patch.strength === '' || patch.strength === 'custom') {
      delete entry.strength
    }
    map[key] = entry
  }
  writeSessionsFile(paths.sessionsFile, map)
  return map
}

function readConfigFile(configFile: string): { config: PurgeConfig; error?: string } {
  try {
    if (!existsSync(configFile)) return { config: { ...DEFAULT_CONFIG } }
    const raw = JSON.parse(readFileSync(configFile, 'utf8')) as Partial<PurgeConfig>
    const mode: PurgeMode = raw.mode === 'replace' || raw.mode === 'append' ? raw.mode : 'strict'
    const thinking: PurgeThinking = VALID_THINKING.includes(String(raw.thinking)) ? (raw.thinking as PurgeThinking) : 'anchor'
    const strength: PurgeStrength | '' = VALID_STRENGTH.includes(String(raw.strength)) ? (raw.strength as PurgeStrength) : ''
    return {
      config: {
        enabled: raw.enabled === true,
        mode,
        source: typeof raw.source === 'string' ? raw.source : '',
        personaId: typeof raw.personaId === 'string' ? raw.personaId.trim() : '',
        thinking,
        primer: raw.primer !== false,
        strength,
      },
    }
  } catch (error) {
    return { config: { ...DEFAULT_CONFIG }, error: error instanceof Error ? error.message : String(error) }
  }
}

function writeConfigFile(configFile: string, next: PurgeConfig): void {
  mkdirSync(dirname(configFile), { recursive: true })
  writeFileSync(configFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
}

function charCount(file: string): number {
  try {
    return existsSync(file) ? readFileSync(file, 'utf8').trim().length : 0
  } catch {
    return 0
  }
}

/**
 * 把安装包里带的扩展（和人设）落到 agent 目录。
 *   - 扩展：以安装包为准，每次启动覆盖一份，随版本升级自动更新。
 *   - 人设：只在「没有」时补一份，用户改过的内容不会被盖掉。
 */
export function ensurePurgeInstalled(options?: { agentDir?: string; bundledDir?: string; bundledDirs?: string[] }): {
  extensionInstalled: boolean
  personaInstalled: boolean
  bundledPersona: boolean
  /** 本次补装的模板数量（只补缺失，不覆盖用户改过的） */
  templatesInstalled: number
  error?: string
} {
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const candidates = options?.bundledDirs
    ?? (options?.bundledDir ? [options.bundledDir] : currentBundledCandidates())
  const paths = purgePaths(agentDir)
  const extensionDir = firstDirWith(candidates, EXTENSION_FILE)
  const personaDir = firstDirWith(candidates, 'persona.md')
  // 模板在安装包的 templates/ 子目录；exe 旁 rescue 目录同理也能带一份
  const templatesDir = firstDirWith(candidates.map((d) => join(d, 'templates')), 'v2-konata.md')
  const result = {
    extensionInstalled: false,
    personaInstalled: false,
    bundledPersona: personaDir !== null,
    templatesInstalled: 0,
    error: undefined as string | undefined,
  }

  try {
    if (extensionDir) {
      mkdirSync(join(agentDir, 'extensions'), { recursive: true })
      copyFileSync(join(extensionDir, EXTENSION_FILE), paths.extensionFile)
      result.extensionInstalled = true
    }
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error)
  }

  try {
    if (personaDir && !existsSync(paths.personaFile)) {
      mkdirSync(paths.purgeDir, { recursive: true })
      copyFileSync(join(personaDir, 'persona.md'), paths.personaFile)
      result.personaInstalled = true
    }
  } catch (error) {
    result.error = result.error ?? (error instanceof Error ? error.message : String(error))
  }

  // 模板槽：只补缺失不覆盖（用户在 personas/ 里改过的模板不会被盖回出厂版）
  try {
    if (templatesDir) {
      for (const file of readdirSync(templatesDir)) {
        if (!file.endsWith('.md')) continue
        const target = join(paths.personasDir, file)
        if (existsSync(target)) continue
        mkdirSync(paths.personasDir, { recursive: true })
        copyFileSync(join(templatesDir, file), target)
        result.templatesInstalled += 1
      }
    }
  } catch (error) {
    result.error = result.error ?? (error instanceof Error ? error.message : String(error))
  }

  return result
}

export function getPurgeState(options?: { agentDir?: string; bundledDir?: string; bundledDirs?: string[] }): PurgeState {
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const candidates = options?.bundledDirs
    ?? (options?.bundledDir ? [options.bundledDir] : currentBundledCandidates())
  const paths = purgePaths(agentDir)
  const { config, error } = readConfigFile(paths.configFile)
  // 人设解析顺序与扩展保持一致：source > personaId 模板 > default 模板 > 经典 persona.md
  const personaFile = resolvePersonaFile(config, agentDir)
  const personaDir = firstDirWith(candidates, 'persona.md')
  const sessions = readSessionsFile(paths.sessionsFile)
  let personaHasPrimer = false
  try {
    if (existsSync(personaFile)) {
      personaHasPrimer = /<!--\s*primer:(?:user|assistant)\s*-->/i.test(readFileSync(personaFile, 'utf8'))
    }
  } catch {
    /* 读不动就当没有 */
  }
  const state: PurgeState = {
    ...config,
    configFile: paths.configFile,
    extensionFile: paths.extensionFile,
    extensionInstalled: existsSync(paths.extensionFile),
    personaFile,
    personaExists: existsSync(personaFile),
    personaChars: charCount(personaFile),
    personaHasPrimer,
    templatesDir: paths.personasDir,
    templates: listPersonaTemplates(agentDir),
    sessionOverrideCount: Object.keys(sessions).length,
    bundledPersona: personaDir !== null,
    bundledPersonaFile: personaDir ? join(personaDir, 'persona.md') : '',
    bundledDir: candidates[0] ?? '',
  }
  if (error) state.error = error
  return state
}

export function setPurgeEnabled(enabled: boolean, options?: { agentDir?: string }): PurgeState {
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const paths = purgePaths(agentDir)
  const { config } = readConfigFile(paths.configFile)
  writeConfigFile(paths.configFile, { ...config, enabled: enabled === true })
  return getPurgeState({ ...options, agentDir })
}

export function setPurgeMode(mode: string, options?: { agentDir?: string }): PurgeState {
  const normalized: PurgeMode = mode === 'replace' || mode === 'append' ? mode : 'strict'
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const paths = purgePaths(agentDir)
  const { config } = readConfigFile(paths.configFile)
  // 手调模式 → 强度落 custom，避免预设档把模式盖回去（与扩展 /purge mode 同规则）
  writeConfigFile(paths.configFile, { ...config, mode: normalized, strength: 'custom' })
  return getPurgeState({ ...options, agentDir })
}

/** 预设档当前实际用的 mode（与扩展 effectiveKnobs 同规则）：手调散装字段前先把预设落盘，避免切 custom 后暴露陈旧的 mode 原始值。 */
function resolvePresetMode(config: PurgeConfig): PurgeMode {
  switch (config.strength) {
    case 'max':
      return 'strict'
    case 'standard':
      return 'replace'
    case 'light':
      return 'append'
    default:
      return config.mode
  }
}

/** 切换思考引导（anchor/tool_cot/suppress/off）。 */
export function setPurgeThinking(thinking: string, options?: { agentDir?: string }): PurgeState {
  const normalized: PurgeThinking = VALID_THINKING.includes(thinking) ? (thinking as PurgeThinking) : 'anchor'
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const paths = purgePaths(agentDir)
  const { config } = readConfigFile(paths.configFile)
  // 手调引导 → 强度落 custom，避免预设档把引导盖回去（与 setPurgeMode 同规则）
  writeConfigFile(paths.configFile, {
    ...config,
    mode: resolvePresetMode(config),
    thinking: normalized,
    strength: 'custom',
  })
  return getPurgeState({ ...options, agentDir })
}

/** primer 首轮示范开关。 */
export function setPurgePrimer(primer: boolean, options?: { agentDir?: string }): PurgeState {
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const paths = purgePaths(agentDir)
  const { config } = readConfigFile(paths.configFile)
  // 手调示范 → 强度落 custom，避免预设档把 primer 盖回去（与 setPurgeMode 同规则）
  writeConfigFile(paths.configFile, {
    ...config,
    mode: resolvePresetMode(config),
    primer: primer === true,
    strength: 'custom',
  })
  return getPurgeState({ ...options, agentDir })
}

/** 强度档位：max/standard/light 预设压过散装字段；custom 回到手调。 */
export function setPurgeStrength(strength: string, options?: { agentDir?: string }): PurgeState {
  const normalized: PurgeStrength = VALID_STRENGTH.includes(strength) ? (strength as PurgeStrength) : 'custom'
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const paths = purgePaths(agentDir)
  const { config } = readConfigFile(paths.configFile)
  writeConfigFile(paths.configFile, { ...config, strength: normalized })
  return getPurgeState({ ...options, agentDir })
}

/** 选择人设模板（personas/<id>.md）；空串/default = 默认解析顺序。 */
export function setPurgePersona(personaId: string, options?: { agentDir?: string }): PurgeState {
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const paths = purgePaths(agentDir)
  const { config } = readConfigFile(paths.configFile)
  const id = String(personaId ?? '').trim()
  writeConfigFile(paths.configFile, { ...config, personaId: id === 'default' || !PERSONA_ID_RE.test(id) ? '' : id, source: '' })
  return getPurgeState({ ...options, agentDir })
}

/**
 * 「存为模板」：文件名即 personaId。
 * text 为空时复制当前生效人设文件的正文 —— 设置页不用自己读文件，路径逻辑只在主进程一处。
 */
export function savePersonaTemplate(
  personaId: string,
  text: string,
  options?: { agentDir?: string },
): PurgeState {
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const paths = purgePaths(agentDir)
  const id = String(personaId ?? '').trim().toLowerCase().replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
  if (!id) throw new Error('模板名只能包含字母、数字、-、_')
  let body = String(text ?? '')
  if (!body.trim()) {
    const { config } = readConfigFile(paths.configFile)
    const sourceFile = resolvePersonaFile(config, agentDir)
    body = existsSync(sourceFile) ? readFileSync(sourceFile, 'utf8') : ''
    if (!body.trim()) throw new Error('当前没有可保存的人设内容')
  }
  mkdirSync(paths.personasDir, { recursive: true })
  writeFileSync(join(paths.personasDir, `${id}.md`), body.endsWith('\n') ? body : `${body}\n`, 'utf8')
  const { config } = readConfigFile(paths.configFile)
  writeConfigFile(paths.configFile, { ...config, personaId: id, source: '' })
  return getPurgeState({ ...options, agentDir })
}

/** 指定人设文件：传空字符串 = 用默认位置 <agentDir>/purge/persona.md。 */
export function setPurgeSource(source: string, options?: { agentDir?: string }): PurgeState {
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const paths = purgePaths(agentDir)
  const { config } = readConfigFile(paths.configFile)
  writeConfigFile(paths.configFile, { ...config, source: String(source ?? '').trim() })
  return getPurgeState({ ...options, agentDir })
}

/** 把外部文本写成人设文件（设置页「导入人设」用）。 */
export function importPurgePersona(text: string, options?: { agentDir?: string }): PurgeState {
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  const paths = purgePaths(agentDir)
  mkdirSync(paths.purgeDir, { recursive: true })
  writeFileSync(paths.personaFile, text.endsWith('\n') ? text : `${text}\n`, 'utf8')
  const { config } = readConfigFile(paths.configFile)
  writeConfigFile(paths.configFile, { ...config, source: '' })
  return getPurgeState({ ...options, agentDir })
}

export function purgeConfigMtime(options?: { agentDir?: string }): number {
  const agentDir = options?.agentDir ?? resolveActiveAgentDir()
  try {
    return statSync(purgePaths(agentDir).configFile).mtimeMs
  } catch {
    return -1
  }
}
