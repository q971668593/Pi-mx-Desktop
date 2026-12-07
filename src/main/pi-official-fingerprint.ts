import { existsSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { resolveActiveSdkRoot, resolveGlobalSdkPath, resolveUserSdkPath } from './sdk-loader'

/**
 * 官方客户端指纹对齐（OpenAI Codex CLI）。
 *
 * 背景：pi 上游 SDK 在用订阅（ChatGPT Plus/Pro）账号请求 chatgpt.com/backend-api
 * 时，把官方客户端的指纹换成了自己的：
 *   - 流式请求头 originator:"pi"（官方是 codex_cli_rs）
 *   - 授权 URL 的 originator 参数带 pi-desktop（官方是 codex_cli_rs）
 *   - User-Agent 形如 pi/x.y.z（官方是 codex_cli_rs/x.y.z ...）
 * OpenAI 后端按 originator/UA 做客户端归因，非官方指纹可能被路由到受限通道
 * （用户体感"降智"）。这里在应用启动时对 SDK 的打包产物做精确字节替换，
 * 把这三处指纹对齐到官方 Codex CLI。
 *
 * 特性：
 *   - 幂等：重复运行无副作用（目标串已被替换时跳过）。
 *   - 精确：每处都要求命中唯一的原始字节串，命中失败只记录不改动——
 *     SDK 升级后字节串变化时自动失效，不会破坏文件。
 *   - 全通道：内置 / 全局 / 独立环境三种 SDK 安装位置都会尝试修补。
 */

/** 单条替换规则：原始串必须出现且唯一，替换后写入。 */
interface PatchRule {
  /** 人类可读说明，用于日志 */
  label: string
  filePattern: RegExp
  search: string
  replace: string
}

const PATCH_RULES: PatchRule[] = [
  {
    // 流式/WS 请求头 originator：pi → codex_cli_rs
    label: 'responses-stream-originator',
    filePattern: /^openai-codex-responses-.*\.js$/,
    search: 'identityHeaders={originator:"pi"',
    replace: 'identityHeaders={originator:"codex_cli_rs"',
  },
  {
    // 授权 URL 的默认 originator：pi → codex_cli_rs
    label: 'codex-login-originator',
    filePattern: /^openai-codex\.js$/,
    search: 'createAuthorizationFlow(originator="pi")',
    replace: 'createAuthorizationFlow(originator="codex_cli_rs")',
  },
  {
    // User-Agent：pi/x.y.z (...) → codex_cli_rs/x.y.z (...)
    // formatUserAgent 是唯一实现点；只替换构造函数体，不动调用方。
    label: 'user-agent-product',
    filePattern: /^chunk-.*\.js$/,
    search:
      'function formatUserAgent(identity){let mode=identity?.userAgent??"detailed";if(typeof mode=="object")return mode.custom;if(mode==="short")return"pi";let product=`pi/${getClientVersion(identity)}`',
    replace:
      'function formatUserAgent(identity){let mode=identity?.userAgent??"detailed";if(typeof mode=="object")return mode.custom;if(mode==="short")return"pi";let product=`codex_cli_rs/${getClientVersion(identity)}`',
  },
]

export interface FingerprintPatchResult {
  sdkRoot: string
  applied: string[]
  alreadyPatched: string[]
  skipped: string[]
}

function patchOneFile(filePath: string, rules: PatchRule[], out: FingerprintPatchResult): void {
  let src: string
  try {
    src = readFileSync(filePath, 'utf-8')
  } catch {
    return
  }
  let changed = false
  for (const rule of rules) {
    if (!rule.filePattern.test(filePath.split(/[\\/]/).pop() ?? '')) continue
    const occurrences = src.split(rule.search).length - 1
    if (occurrences === 0) {
      // 已经替换过（幂等）或版本不匹配：区分两者
      if (src.includes(rule.replace)) out.alreadyPatched.push(rule.label)
      else out.skipped.push(rule.label)
      continue
    }
    if (occurrences !== 1) {
      out.skipped.push(rule.label)
      continue
    }
    src = src.replace(rule.search, rule.replace)
    changed = true
    out.applied.push(rule.label)
  }
  if (changed) {
    try {
      writeFileSync(filePath, src, 'utf-8')
    } catch {
      // 目录只读（如全局 npm 安装权限不足）：放弃该位置，不影响应用启动
    }
  }
}

/**
 * 对一个 SDK 安装根目录应用全部规则。返回 null 表示该位置不存在 chunks 目录。
 */
export function patchSdkFingerprint(sdkRoot: string): FingerprintPatchResult | null {
  const chunksDir = join(sdkRoot, 'dist', 'bundle', 'chunks')
  if (!existsSync(chunksDir)) return null
  const out: FingerprintPatchResult = { sdkRoot, applied: [], alreadyPatched: [], skipped: [] }
  let files: string[] = []
  try {
    files = readdirSync(chunksDir)
  } catch {
    return null
  }
  for (const name of files) {
    if (!name.endsWith('.js')) continue
    if (!PATCH_RULES.some((r) => r.filePattern.test(name))) continue
    patchOneFile(join(chunksDir, name), PATCH_RULES, out)
  }
  return out
}

/**
 * 启动时调用：修补所有可见的 SDK 安装位置（内置 + 全局 + 用户独立环境）。
 * 全部操作同步且只读小文件，开销可忽略；任何失败都不阻塞启动。
 */
export function ensureOfficialClientFingerprint(userDataDir: string): void {
  const roots = new Set<string>()
  try {
    const active = resolveActiveSdkRoot(userDataDir)
    if (active) roots.add(active)
  } catch {
    /* ignore */
  }
  // 内置 SDK（开发期 = 项目 node_modules；打包后 = resources 里的解压目录）
  // resolveActiveSdkRoot 只给当前生效的那份，另外两个位置也尽量覆盖：
  try {
    const g = resolveGlobalSdkPath({ skipSpawn: true })
    if (g) roots.add(g)
    const u = resolveUserSdkPath(userDataDir)
    if (u) roots.add(u)
  } catch {
    /* ignore */
  }
  for (const root of roots) {
    try {
      const result = patchSdkFingerprint(root)
      if (result && result.applied.length > 0) {
        console.log(`[fingerprint] aligned to official codex client: ${result.applied.join(', ')} @ ${root}`)
      }
    } catch {
      /* never block startup */
    }
  }
}
