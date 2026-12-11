import { app, net, shell } from 'electron'
import { createWriteStream } from 'node:fs'
import { mkdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import log from 'electron-log'
import { errorMessage } from '@shared/error-message'
import type { AppUpdateDownloadProgress } from '@shared/app-update'
import { getMainWindow } from './window'
import { verifyArtifactAgainstManifest, type VerifyResult } from './update-verify'

export const APP_UPDATE_DOWNLOAD_PROGRESS_CHANNEL = 'ipc:app-update-download-progress'

let downloadInFlight = false

function sendProgress(payload: AppUpdateDownloadProgress): void {
  const win = getMainWindow()
  if (!win || win.isDestroyed()) return
  win.webContents.send(APP_UPDATE_DOWNLOAD_PROGRESS_CHANNEL, payload)
}

function safeFileName(name: string): string {
  return name.replace(/[^\w.\-()+\s[\]]+/g, '_').slice(0, 180) || 'update.bin'
}

/**
 * Download release asset to temp and open it with the OS (starts installer / AppImage).
 * Non-blocking for UI via progress events; fails quietly if caller swallows errors.
 */
/**
 * T10 校验和拉取：SHA256SUMS.txt 与更新包同源同 release。下载失败/为空返回 null——
 * null 在调用处意味着「无法验证 = 拒绝启动」，绝不降级放行。
 */
async function fetchChecksumManifest(url: string): Promise<string | null> {
  try {
    const response = await net.fetch(url, {
      headers: { 'User-Agent': 'pi-desktop', Accept: 'text/plain,*/*' },
      redirect: 'follow',
    })
    if (!response.ok) return null
    const text = await response.text()
    return text.trim() ? text : null
  } catch {
    return null
  }
}

export async function downloadAndLaunchUpdate(opts: {
  url: string
  fileName: string
  /** SHA256SUMS.txt 的下载地址（来自同一 release 的 assets）。T10：提供则强制验证。 */
  checksumsUrl?: string
}): Promise<{ ok: boolean; path?: string; error?: string }> {
  if (downloadInFlight) {
    return { ok: false, error: 'download_in_progress' }
  }
  const url = String(opts.url || '').trim()
  const fileName = safeFileName(String(opts.fileName || 'update.bin'))
  if (!url.startsWith('https://')) {
    return { ok: false, error: 'invalid_url' }
  }

  downloadInFlight = true
  const dir = join(app.getPath('temp'), 'pi-desktop-updates')
  // Windows 下若上次启动的安装器还没关，目标文件被它独占——unlink 直接 EBUSY 炸掉整个下载。
  // 用带时间戳的唯一文件名绕开占用，顺手在后台清理历史遗留（best-effort，失败静默）。
  const uniqueName = fileName.replace(/(\.\w+)$/, `-${Date.now()}$1`)
  const dest = join(dir, uniqueName)

  try {
    await mkdir(dir, { recursive: true })
    const { readdir } = await import('node:fs/promises')
    void readdir(dir)
      .then((entries) => {
        for (const entry of entries) {
          if (entry === uniqueName) continue
          unlink(join(dir, entry)).catch(() => {
            /* 还被占用就算了，下次再清 */
          })
        }
      })
      .catch(() => {
        /* ok */
      })

    sendProgress({
      phase: 'downloading',
      receivedBytes: 0,
      totalBytes: 0,
      percent: 0,
      fileName,
    })

    const response = await net.fetch(url, {
      headers: { 'User-Agent': 'pi-desktop', Accept: 'application/octet-stream' },
      redirect: 'follow',
    })
    if (!response.ok || !response.body) {
      throw new Error(`download_http_${response.status}`)
    }

    const totalHeader = response.headers.get('content-length')
    const totalBytes = totalHeader ? Number(totalHeader) || 0 : 0
    let receivedBytes = 0

    const nodeStream = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream)
    nodeStream.on('data', (chunk: Buffer | string) => {
      const size = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length
      receivedBytes += size
      const percent =
        totalBytes > 0 ? Math.min(100, Math.floor((receivedBytes / totalBytes) * 100)) : -1
      sendProgress({
        phase: 'downloading',
        receivedBytes,
        totalBytes,
        percent,
        fileName,
      })
    })

    await pipeline(nodeStream, createWriteStream(dest))

    // T10 校验和闸：调用方给了清单地址就必须验证通过才能启动安装器。
    // 清单拉取失败、无条目、摘要不符——全部拒绝并删除已下载文件。
    if (opts.checksumsUrl) {
      const manifest = await fetchChecksumManifest(opts.checksumsUrl)
      let verdict: VerifyResult
      if (!manifest) {
        verdict = { status: 'rejected', reason: 'SHA256SUMS 清单拉取失败——无法验证更新包，拒绝启动' }
      } else {
        verdict = await verifyArtifactAgainstManifest(manifest, fileName, dest)
      }
      if (verdict.status === 'rejected') {
        try {
          await unlink(dest)
        } catch {
          /* ok */
        }
        log.warn('[Updater] checksum verification rejected:', verdict.reason)
        throw new Error(`checksum_rejected: ${verdict.reason}`)
      }
      log.info('[Updater] checksum verified:', fileName, verdict.sha256.slice(0, 16))
    }

    sendProgress({
      phase: 'launching',
      receivedBytes,
      totalBytes: totalBytes || receivedBytes,
      percent: 100,
      fileName,
    })

    const openError = await shell.openPath(dest)
    if (openError) {
      throw new Error(openError)
    }

    sendProgress({
      phase: 'done',
      receivedBytes,
      totalBytes: totalBytes || receivedBytes,
      percent: 100,
      fileName,
    })
    log.info('[Updater] launched installer:', dest)
    return { ok: true, path: dest }
  } catch (error: unknown) {
    const message = error instanceof Error ? errorMessage(error) : errorMessage(error)
    log.warn('[Updater] download/launch failed:', message)
    sendProgress({
      phase: 'error',
      receivedBytes: 0,
      totalBytes: 0,
      percent: -1,
      fileName,
      error: message,
    })
    return { ok: false, error: message }
  } finally {
    downloadInFlight = false
  }
}
