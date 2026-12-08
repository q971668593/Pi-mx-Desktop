/** Shared app-update payloads (main → renderer). */

export type AppUpdateAssetKind = 'setup' | 'portable' | 'dmg' | 'zip' | 'appimage' | 'deb' | 'other'

export type AppUpdateAsset = {
  name: string
  url: string
  size: number
  kind: AppUpdateAssetKind
}

/** SHA256SUMS.txt 清单资产名（与 scripts/generate-release-checksums.mjs 输出一致）。 */
export const CHECKSUM_MANIFEST_ASSET_NAME = 'SHA256SUMS.txt'

export type AppUpdateAvailableInfo = {
  currentVersion: string
  latestVersion: string
  releaseUrl: string
  /** GitHub release body (markdown), empty if none */
  releaseNotes: string
  /** Preferred download for this platform, if any */
  downloadUrl: string | null
  downloadName: string | null
  /** SHA256SUMS.txt 下载地址——存在即强制校验和验证（T10），缺失/不符拒绝启动 */
  checksumsUrl: string | null
  assets: AppUpdateAsset[]
}

/** Why a check failed — a stable enum so the renderer never sees raw network text. */
export type AppUpdateCheckFailureReason =
  | 'rate_limit'
  | 'timeout'
  | 'network'
  | 'no_release'
  | 'http'
  | 'unknown'

export type AppUpdateCheckResult =
  | { status: 'available'; update: AppUpdateAvailableInfo }
  | { status: 'up-to-date'; currentVersion: string; latestVersion: string }
  | { status: 'error'; reason?: AppUpdateCheckFailureReason }

export type AppUpdateDownloadProgress = {
  phase: 'downloading' | 'launching' | 'done' | 'error'
  receivedBytes: number
  totalBytes: number
  /** 0–100 when total known, else -1 */
  percent: number
  fileName?: string
  error?: string
}
