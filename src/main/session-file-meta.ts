import { open, type FileHandle } from 'node:fs/promises'

export type SessionFileMeta = {
  sessionId: string
  cwd: string | null
}

export function sessionFilePathForFs(sessionFile: string): string {
  if (process.platform !== 'win32' || !sessionFile.startsWith('//')) return sessionFile
  return `\\\\${sessionFile.slice(2).replace(/\//g, '\\')}`
}

export async function readSessionMetaFromFile(sessionFile: string): Promise<SessionFileMeta | null> {
  const filePath = sessionFilePathForFs(sessionFile)
  if (!filePath) return null
  let handle: FileHandle | null = null
  try {
    // Session JSONL can be large. Metadata lives in its first non-empty line, so
    // only read a bounded prefix, asynchronously (UNC reads must not block Main).
    handle = await open(filePath, 'r')
    const cap = 64 * 1024
    const chunks: Buffer[] = []
    const scratch = Buffer.allocUnsafe(4 * 1024)
    let total = 0
    let raw = ''
    while (total < cap) {
      const { bytesRead } = await handle.read(scratch, 0, Math.min(scratch.length, cap - total), total)
      if (bytesRead === 0) break
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)))
      total += bytesRead
      raw = Buffer.concat(chunks, total).toString('utf8')
      // Stop once the buffered prefix contains a complete non-empty line; a bare
      // newline is not enough (the file may start with blank lines).
      if (/\S[^\n]*\n/.test(raw)) break
    }
    const firstLine = raw.split(/\r?\n/).find((line) => line.trim())?.trim() ?? ''
    if (!firstLine) return null
    const header = JSON.parse(firstLine) as {
      type?: string
      id?: unknown
      cwd?: unknown
    }
    if (header.type !== 'session' || !header.id) return null
    const cwd = typeof header.cwd === 'string' && header.cwd.trim() ? header.cwd.trim() : null
    return {
      sessionId: String(header.id),
      cwd,
    }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

export async function readSessionIdFromFile(sessionFile: string): Promise<string | null> {
  return (await readSessionMetaFromFile(sessionFile))?.sessionId ?? null
}

/**
 * 按 entry id 查一条 JSONL 记录的 timestamp（epoch ms）。
 * 行级扫描、命中即停；找不到或时间戳缺失返回 null。
 * 用于会话回退：目标消息的 timestamp 决定选哪个 pi-rewind 检查点。
 */
export async function readEntryTimestampFromFile(sessionFile: string, entryId: string): Promise<number | null> {
  const filePath = sessionFilePathForFs(sessionFile)
  if (!filePath || !entryId) return null
  const needle = `"id":"${entryId}"`
  let handle: FileHandle | null = null
  try {
    handle = await open(filePath, 'r')
    const scratch = Buffer.allocUnsafe(64 * 1024)
    let carry = ''
    let pos = 0
    for (;;) {
      const { bytesRead } = await handle.read(scratch, 0, scratch.length, pos)
      if (bytesRead === 0) break
      pos += bytesRead
      carry += scratch.subarray(0, bytesRead).toString('utf8')
      const lines = carry.split('\n')
      // 最后一段可能是不完整的行，留给下一轮
      carry = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.includes(needle)) continue
        try {
          const entry = JSON.parse(line) as { id?: unknown; timestamp?: unknown }
          const ms = typeof entry.timestamp === 'number' ? entry.timestamp : typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
          if (entry.id === entryId && Number.isFinite(ms)) return ms
        } catch {
          /* 行不完整或非 JSON：继续 */
        }
      }
    }
    // 文件无结尾换行时，最后一行在 carry 里
    if (carry.includes(needle)) {
      try {
        const entry = JSON.parse(carry) as { id?: unknown; timestamp?: unknown }
        const ms = typeof entry.timestamp === 'number' ? entry.timestamp : typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
        if (entry.id === entryId && Number.isFinite(ms)) return ms
      } catch {
        /* ignore */
      }
    }
    return null
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}
