import { open, stat } from 'node:fs/promises'
import { extname } from 'path'
import { shell } from 'electron'
import log from 'electron-log'
import { resolvePathUnderWorkspace, workspaceFsCopyFile, workspaceFsCreate, workspaceFsListDir, workspaceFsReadText, workspaceFsRename, workspaceFsTrash, workspaceFsWriteText } from '../../workspace-fs'
import { resolveActionableImage } from '../../image-file-access'
import { locateWorkspaceFile } from '../../workspace-file-locate'
import { invalidateWorkspaceFileSearchIndex, primeWorkspaceFileSearchIndex, workspaceFsResolveFileNames, workspaceFsSearch } from '../../workspace-file-search'
import { registerHandler, registerHandlerWithSchema } from '../registry'
import { decideShellOpenAction } from '../../shell-open-safety'
import { wslPathToWindows } from '@shared/wsl-path'
import { isSshWindowsPath } from '../../ssh/ssh-exec'
import { sessionPreviewProcess } from '../../session-preview-process'
import { getAgentRuntimeConfig } from '../../wsl/runtime-config'
import {
  shellOpenPathSchema,
  shellReadImagePreviewSchema,
  shellReadBinaryPreviewSchema,
  shellShowItemSchema,
  workspaceFsListDirSchema,
  workspaceFsResolveFileNamesSchema,
  workspaceFsSearchSchema,
  workspaceFsReadTextSchema,
  workspaceFsWriteTextSchema,
  workspaceFsRenameSchema,
  workspaceFsTrashSchema,
  workspaceFsCreateSchema,
  workspaceFsCopyFileSchema,
  workspaceFsClipboardDebugSchema,
} from '../schemas'

const IMAGE_PREVIEW_MAX_BYTES = 8 * 1024 * 1024

/** 办公文档预览（PDF/Word）比图片大得多，给独立上限；超限回落“在系统中打开”。 */
const BINARY_PREVIEW_MAX_BYTES = 32 * 1024 * 1024

/** 二进制预览白名单：只允许明确支持预览的办公文档类型，防止被当成任意文件读取通道。 */
const BINARY_PREVIEW_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}

/** WebP/AVIF/BMP 这些浏览器能直接画，但必须给对 MIME：octet-stream 的 data URL 不会渲染。 */
const IMAGE_PREVIEW_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff',
}

function shellPath(input: string): string {
  if (process.platform !== 'win32' || !input.startsWith('/') || input.startsWith('//')) return input
  const runtime = getAgentRuntimeConfig()
  return runtime.mode === 'wsl' ? wslPathToWindows(runtime.distro, input) : input
}

async function resolveImagePreviewPath(req: { workspaceRoot: string; path: string }): Promise<
  | { ok: true; abs: string }
  | { ok: false; error: string }
> {
  const resolved = await resolveActionableImage(String(req.path || ''), req.workspaceRoot)
  return 'abs' in resolved ? { ok: true, abs: resolved.abs } : { ok: false, error: resolved.error }
}

/** Read at most `maxBytes`; null when the file holds more (e.g. it grew after the size check). */
async function readBoundedFile(path: string, maxBytes: number): Promise<Buffer | null> {
  const handle = await open(path, 'r')
  try {
    const chunks: Buffer[] = []
    let total = 0
    while (total <= maxBytes) {
      const chunk = Buffer.allocUnsafe(Math.min(1024 * 1024, maxBytes + 1 - total))
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, total)
      if (bytesRead === 0) break
      chunks.push(chunk.subarray(0, bytesRead))
      total += bytesRead
    }
    return total > maxBytes ? null : Buffer.concat(chunks, total)
  } finally {
    await handle.close()
  }
}

export function registerWorkspaceFsHandlers(): void {
  registerHandlerWithSchema('ipc:shell.openPath', shellOpenPathSchema, async (req) => {
    const p = shellPath(String(req.path || ''))
    if (!p) return { ok: false }
    if (decideShellOpenAction(p) === 'reveal') {
      // Never let a rendered link launch an executable; show it in the file manager instead.
      shell.showItemInFolder(p)
      return { ok: true, revealed: true }
    }
    try {
      const error = await shell.openPath(p)
      return error ? { ok: false, error } : { ok: true }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  registerHandlerWithSchema('ipc:shell.showItemInFolder', shellShowItemSchema, async (req) => {
    const p = shellPath(String(req.path || ''))
    if (!p) return { ok: false }
    shell.showItemInFolder(p)
    return { ok: true }
  })

  registerHandlerWithSchema('ipc:workspace.fs.listDir', workspaceFsListDirSchema, async (req) => {
    // SSH 接线：远程工作区路径在本地不存在，走 WSL/SSH 预览进程的 remoteFs
    if (isSshWindowsPath(req.workspaceRoot)) {
      return sessionPreviewProcess.remoteFs('fs.listDir', {
        workspaceRoot: req.workspaceRoot,
        path: req.path != null ? req.path : '.',
        includeDotfiles: req.includeDotfiles === true,
      })
    }
    if (!req.path || req.path === '.') void primeWorkspaceFileSearchIndex(req.workspaceRoot)
    return workspaceFsListDir({
      workspaceRoot: req.workspaceRoot,
      path: req.path != null ? req.path : '.',
      includeDotfiles: req.includeDotfiles === true,
    })
  })

  registerHandlerWithSchema('ipc:workspace.fs.search', workspaceFsSearchSchema, async (req) => {
    if (isSshWindowsPath(req.workspaceRoot)) {
      return sessionPreviewProcess.remoteFs('fs.search', {
        workspaceRoot: req.workspaceRoot,
        query: req.query,
        maxResults: req.maxResults,
      })
    }
    return workspaceFsSearch(req)
  })

  registerHandlerWithSchema('ipc:workspace.fs.resolveFileNames', workspaceFsResolveFileNamesSchema, async (req) => {
    return workspaceFsResolveFileNames(req.workspaceRoot, req.names)
  })

  registerHandlerWithSchema('ipc:workspace.fs.readText', workspaceFsReadTextSchema, async (req) => {
    if (isSshWindowsPath(req.workspaceRoot)) {
      return sessionPreviewProcess.remoteFs('fs.readText', {
        workspaceRoot: req.workspaceRoot,
        path: req.path,
        maxBytes: req.maxBytes,
      })
    }
    return workspaceFsReadText({
      workspaceRoot: req.workspaceRoot,
      path: req.path,
      maxBytes: req.maxBytes,
    })
  })

  registerHandlerWithSchema('ipc:workspace.fs.writeText', workspaceFsWriteTextSchema, async (req) => {
    return workspaceFsWriteText(req)
  })

  registerHandlerWithSchema('ipc:workspace.fs.rename', workspaceFsRenameSchema, async (req) => {
    if (isSshWindowsPath(req.workspaceRoot)) {
      return sessionPreviewProcess.remoteFs('fs.rename', {
        workspaceRoot: req.workspaceRoot,
        relativePath: req.relativePath,
        newName: req.newName,
      })
    }
    const result = await workspaceFsRename({
      workspaceRoot: req.workspaceRoot,
      relativePath: req.relativePath,
      newName: req.newName,
    })
    if (result.ok) invalidateWorkspaceFileSearchIndex(req.workspaceRoot)
    return result
  })

  registerHandlerWithSchema('ipc:workspace.fs.trash', workspaceFsTrashSchema, async (req) => {
    const result = await workspaceFsTrash({
      workspaceRoot: req.workspaceRoot,
      relativePath: req.relativePath,
    })
    if (result.ok) invalidateWorkspaceFileSearchIndex(req.workspaceRoot)
    return result
  })

  registerHandlerWithSchema('ipc:workspace.fs.create', workspaceFsCreateSchema, async (req) => {
    if (isSshWindowsPath(req.workspaceRoot)) {
      return sessionPreviewProcess.remoteFs('fs.create', {
        workspaceRoot: req.workspaceRoot,
        relativePath: req.relativePath,
        isDirectory: req.isDirectory === true,
      })
    }
    const result = await workspaceFsCreate({
      workspaceRoot: req.workspaceRoot,
      relativePath: req.relativePath,
      isDirectory: req.isDirectory === true,
    })
    if (result.ok) invalidateWorkspaceFileSearchIndex(req.workspaceRoot)
    return result
  })

  registerHandlerWithSchema('ipc:workspace.fs.copyFile', workspaceFsCopyFileSchema, async (req) => {
    const result = await workspaceFsCopyFile(req)
    if (result.ok) invalidateWorkspaceFileSearchIndex(req.workspaceRoot)
    return result
  })

  registerHandlerWithSchema('ipc:workspace.fs.clipboardDebug', workspaceFsClipboardDebugSchema, async (event) => {
    log.info('[workspace-file-paste]', JSON.stringify(event))
    return { ok: true }
  })

  registerHandlerWithSchema('ipc:shell.readImagePreview', shellReadImagePreviewSchema, async (req) => {
    let resolved = await resolveImagePreviewPath(req)
    const looksImage = /\.(png|jpe?g|webp|gif|bmp|svg|avif|ico|tiff?)$/i.test(String(req.path || ''))
    if (!resolved.ok && looksImage) {
      // 模型写的图片路径经常不可靠：可能是相对「工具 cwd」的短路径、被它挪过目录、甚至写成
      // 另一个项目下的路径。只要还是图片扩展名，就按文件名在工作区里再找一次（含 generated-images）。
      const located = await locateWorkspaceFile(req.workspaceRoot, req.path, { preferSuffix: true })
      if (located) resolved = { ok: true, abs: located }
    }
    if (!resolved.ok) return { ok: false, error: resolved.error }
    const p = resolved.abs
    const st = await stat(p).catch(() => null)
    if (!st) return { ok: false, error: 'not_found' }
    try {
      if (!st.isFile() || st.size > IMAGE_PREVIEW_MAX_BYTES) return { ok: false, error: 'too_large' }
      const mime = IMAGE_PREVIEW_MIME[extname(p).toLowerCase()] || 'application/octet-stream'
      const buf = await readBoundedFile(p, IMAGE_PREVIEW_MAX_BYTES)
      if (!buf) return { ok: false, error: 'too_large' }
      const dataUrl = `data:${mime};base64,${buf.toString('base64')}`
      // path 回传解析后的绝对路径：卡片右键「复制路径/在文件夹中显示」用它，不再拿相对路径去试。
      return { ok: true, dataUrl, mimeType: mime, path: p }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  registerHandlerWithSchema('ipc:shell.readBinaryPreview', shellReadBinaryPreviewSchema, async (req) => {
    if (isSshWindowsPath(req.workspaceRoot)) return { ok: false, error: 'remote_unsupported' }
    const ext = extname(req.path).toLowerCase()
    if (!Object.hasOwn(BINARY_PREVIEW_MIME, ext)) return { ok: false, error: 'unsupported_type' }
    const maxBytes = ext === '.docx' ? 8 * 1024 * 1024 : BINARY_PREVIEW_MAX_BYTES
    try {
      const resolved = await resolvePathUnderWorkspace(shellPath(req.workspaceRoot), req.path)
      if (!resolved.ok) return { ok: false, error: resolved.error }
      const st = await stat(resolved.abs).catch(() => null)
      if (!st || !st.isFile()) return { ok: false, error: 'not_found' }
      if (st.size > maxBytes) return { ok: false, error: 'too_large' }
      const buf = await readBoundedFile(resolved.abs, maxBytes)
      if (!buf) return { ok: false, error: 'too_large' }
      return { ok: true, bytes: Uint8Array.from(buf) }
    } catch {
      return { ok: false, error: 'read_failed' }
    }
  })
}
