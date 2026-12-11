/**
 * T10 发布产物校验和验证：SHA256SUMS.txt 解析 + 单产物验证。
 * 纯函数层（parse/verify 计算）与 IO 层（readFile）分离——verify 可注入自定义 readFile 便于测试。
 *
 * 安全契约：任何不匹配（文件缺失、摘要不符、manifest 无条目、格式损坏）
 * 一律 reject，绝不静默放行——「拒绝校验和不符的更新包」验收口径。
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'

export type ChecksumEntry = { sha256: string; path: string }

/** 解析 `sha256  path`（两空格分隔，与 scripts/generate-release-checksums.mjs 输出一致）格式。 */
export function parseChecksumManifest(text: string): ChecksumEntry[] {
  const entries: ChecksumEntry[] = []
  for (const rawLine of String(text).split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    const match = line.match(/^([0-9a-f]{64})\s+(.+)$/i)
    if (!match) throw new Error(`SHA256SUMS 格式损坏：${line.slice(0, 80)}`)
    entries.push({ sha256: match[1].toLowerCase(), path: match[2].replace(/\\/g, '/') })
  }
  return entries
}

/**
 * GitHub 上传 release asset 时会把文件名里的空格替换成点号：
 * 本地产物 `Pi mx-Setup-x.y.z-x64.exe` → 线上资产 `Pi.mx-Setup-x.y.z-x64.exe`。
 * SHA256SUMS 在本地生成时写的是带空格的原始名，而应用下载回来的是 GitHub 资产名，
 * 直接精确匹配永远对不上——空格 / 点号互算同一文件。
 */
function normalizeAssetName(name: string): string {
  return name.replace(/[\s.]+/g, '.')
}

/** 在 manifest 里按相对路径找条目；文件名按 GitHub 资产命名规约归一化（空格↔点号）后比较。 */
export function findChecksumEntry(entries: ChecksumEntry[], relPath: string): ChecksumEntry | null {
  const normalized = normalizeAssetName(relPath.replace(/\\/g, '/').replace(/^\.\//, ''))
  return entries.find((entry) => normalizeAssetName(entry.path.replace(/^\.\//, '')) === normalized) ?? null
}

export async function sha256File(absPath: string): Promise<string> {
  const hash = createHash('sha256')
  // 流式哈希：安装包常达数百 MB，整块 readFile 会双倍占内存
  for await (const chunk of createReadStream(absPath)) {
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

export type VerifyResult =
  | { status: 'verified'; sha256: string }
  | { status: 'rejected'; reason: string }

/**
 * 验证单个已下载产物：
 * - manifest 里必须有条目，缺失 = reject（manifest 无条目可能是被替换的下载包）；
 * - 实际 sha256 必须与条目一致，不符 = reject；
 * - 文件读不到 = reject。
 */
export async function verifyArtifactAgainstManifest(
  manifestText: string,
  relPath: string,
  absPath: string,
): Promise<VerifyResult> {
  let entries: ChecksumEntry[]
  try {
    entries = parseChecksumManifest(manifestText)
  } catch (error) {
    return { status: 'rejected', reason: error instanceof Error ? error.message : String(error) }
  }
  const entry = findChecksumEntry(entries, relPath)
  if (!entry) {
    return { status: 'rejected', reason: `SHA256SUMS 中没有 ${relPath} 的条目——拒绝安装来源不明的更新包` }
  }
  let actual: string
  try {
    actual = await sha256File(absPath)
  } catch {
    return { status: 'rejected', reason: `更新包读取失败：${relPath}` }
  }
  if (actual !== entry.sha256) {
    return {
      status: 'rejected',
      reason: `校验和不符：${relPath} 期望 ${entry.sha256.slice(0, 16)}… 实际 ${actual.slice(0, 16)}…——拒绝安装`,
    }
  }
  return { status: 'verified', sha256: actual }
}

/**
 * 从 release assets 里找 SHA256SUMS 清单文件的下载地址。
 * 命名约定与 generate-release-checksums.mjs 输出一致（SHA256SUMS.txt）。
 */
export function findChecksumAssetUrl(assets: { name: string; url: string }[]): string | null {
  const hit = assets.find((asset) => /^sha256sums(\.txt)?$/i.test(asset.name.trim()))
  return hit?.url ?? null
}
