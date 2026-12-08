import { viewSessionKeyOf, type ViewKeyInput } from '@renderer/stores/session-state'
import { ipcClient } from '@renderer/lib/ipc-client'
import type { Segment, StagedImage } from './attachments'

export type ComposerDraftContext = ViewKeyInput

/** Unsent composer text per session; keyed exactly like `sessionStates` (session file or draft). */
const transientDrafts = new Map<string, Segment[]>()
/** Unsent staged images per session, same keying (images live outside the editor). */
const transientImages = new Map<string, StagedImage[]>()

// ── T7.7 崩溃持久化 ──────────────────────────────────────────────
// 内存 Map 仍是读取热路径（同步）；每次 remember 经防抖写 ipc:kv.set，
// 主进程 write-behind 再合并落 SQLite——进程崩溃/重启后可从 kv 恢复。
// dataUrl（缩略图 base64，可能数百 KB）不持久化：恢复时图片 chip 退回图标，
// 文件本体在磁盘上，发送路径不受影响。

const PERSIST_DEBOUNCE_MS = 800
const KV_NAMESPACE = 'composer-draft'

type PersistedDraft = {
  segments: Segment[]
  images: { path: string; name: string; mimeType: string }[]
}

const persistTimers = new Map<string, ReturnType<typeof setTimeout>>()

function persistNow(contextKey: string): void {
  const segments = transientDrafts.get(contextKey) ?? []
  const images = transientImages.get(contextKey) ?? []
  if (segments.length === 0 && images.length === 0) {
    void ipcClient.invoke('kv.delete', { namespace: KV_NAMESPACE, key: contextKey }).catch(() => undefined)
    return
  }
  const payload: PersistedDraft = {
    segments,
    images: images.map((image) => ({ path: image.path, name: image.name, mimeType: image.mimeType })),
  }
  void ipcClient.invoke('kv.set', { namespace: KV_NAMESPACE, key: contextKey, value: payload }).catch(() => undefined)
}

function schedulePersist(contextKey: string): void {
  const existing = persistTimers.get(contextKey)
  if (existing) clearTimeout(existing)
  persistTimers.set(
    contextKey,
    setTimeout(() => {
      persistTimers.delete(contextKey)
      persistNow(contextKey)
    }, PERSIST_DEBOUNCE_MS),
  )
}

/** 立即持久化并取消防抖——clear/发送成功路径用，避免已删除的草稿被迟到写复活。 */
function flushPersist(contextKey: string): void {
  const existing = persistTimers.get(contextKey)
  if (existing) {
    clearTimeout(existing)
    persistTimers.delete(contextKey)
  }
  persistNow(contextKey)
}

/**
 * 从 SQLite 恢复草稿到内存。仅当内存中没有该 key 的草稿时生效（内存是更新的事实源）。
 * 返回是否恢复到了内容——调用方据此重渲染编辑器。
 */
export async function hydrateTransientComposerDraft(contextKey: string): Promise<boolean> {
  if (transientDrafts.has(contextKey) || transientImages.has(contextKey)) return false
  try {
    const result = (await ipcClient.invoke('kv.get', { namespace: KV_NAMESPACE, key: contextKey })) as {
      ok?: boolean
      value?: PersistedDraft | null
    }
    if (!result?.ok || !result.value) return false
    // 审查修复：await 期间用户可能已开始输入——内存此时是更新的事实源，
    // 落盘前的旧草稿不得覆盖新鲜输入（否则用户前几个字被吞）。
    if (transientDrafts.has(contextKey) || transientImages.has(contextKey)) return false
    const { segments, images } = result.value
    let restored = false
    if (Array.isArray(segments) && segments.length > 0) {
      transientDrafts.set(contextKey, segments)
      restored = true
    }
    if (Array.isArray(images) && images.length > 0) {
      transientImages.set(
        contextKey,
        images.map((image) => ({ ...image })),
      )
      restored = true
    }
    return restored
  } catch {
    return false
  }
}

export function composerDraftContextKey(context: ComposerDraftContext): string {
  return viewSessionKeyOf(context)
}

export function rememberTransientComposerDraft(contextKey: string, segments: Segment[]): void {
  if (segments.length === 0) {
    transientDrafts.delete(contextKey)
    schedulePersist(contextKey)
    return
  }
  transientDrafts.set(contextKey, segments)
  schedulePersist(contextKey)
}

export function readTransientComposerDraft(contextKey: string): Segment[] | null {
  return transientDrafts.get(contextKey) ?? null
}

export function clearTransientComposerDraft(contextKey: string): void {
  transientDrafts.delete(contextKey)
  transientImages.delete(contextKey)
  flushPersist(contextKey)
}

export function rememberTransientComposerImages(contextKey: string, images: StagedImage[]): void {
  if (images.length === 0) {
    transientImages.delete(contextKey)
    schedulePersist(contextKey)
    return
  }
  transientImages.set(contextKey, images)
  schedulePersist(contextKey)
}

export function readTransientComposerImages(contextKey: string): StagedImage[] | null {
  return transientImages.get(contextKey) ?? null
}
