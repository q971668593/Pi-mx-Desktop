// Knowledge-reference plumbing for the composer: chip content cache + insertion helper.
// README content is never written into the DOM — chips carry identity only, and the send
// path looks content up here (or re-reads it over IPC for restored drafts / cache misses).

import { create } from 'zustand'
import { ipcClient } from '@renderer/lib/ipc-client'
import { newAttachmentChipId, type AttachmentMeta } from '@renderer/features/composer/attachments'
import type { KnowledgeEntryDetail, KnowledgeScope } from '@shared/knowledge-base'
import type { KnowledgeRefPayload } from '@shared/ipc-contract'
import { useUIStore } from '@renderer/stores/ui-store'

interface KbCachedRef {
  scope: KnowledgeScope
  folderName: string
  versionHash: string
  content: string
}

/** chipId → reference payload, filled when the chip is inserted. */
const chipContents = new Map<string, KbCachedRef>()

function cacheKbChipContent(chipId: string, detail: KnowledgeEntryDetail): void {
  chipContents.set(chipId, {
    scope: detail.scope,
    folderName: detail.folderName,
    versionHash: detail.versionHash,
    content: detail.rawContent || detail.content,
  })
  // Cheap bound: references are short-lived, but a long session can stack up chips.
  if (chipContents.size > 200) {
    const oldest = chipContents.keys().next().value
    if (oldest) chipContents.delete(oldest)
  }
}

/**
 * Read an entry and prepare a kb chip: the chipId is assigned up-front (createAttachmentChip
 * honors a provided chipId) so the README content is cached under the chip's final identity.
 * Returns undefined when the entry can not be read.
 */
export async function loadKbChip(scope: KnowledgeScope, projectRoot: string | undefined, folderName: string): Promise<AttachmentMeta | undefined> {
  const res = (await ipcClient.invoke('knowledge.read', { scope, projectRoot, folderName }).catch(() => undefined)) as
    | { ok?: boolean; entry?: KnowledgeEntryDetail }
    | undefined
  if (!res?.ok || !res.entry) return undefined
  const chipId = newAttachmentChipId()
  cacheKbChipContent(chipId, res.entry)
  return {
    path: `kb://${res.entry.scope}/${res.entry.folderName}`,
    name: res.entry.folderName,
    kind: 'kb',
    kbScope: res.entry.scope,
    kbVersionHash: res.entry.versionHash,
    chipId,
  }
}

/**
 * Resolve a kb chip's payload for the send path: prefer the cache, fall back to an IPC read
 * (restored drafts have chips but no cache entries). Returns undefined when unreadable — the
 * send then goes out with the in-text marker only.
 */
export async function resolveKbRefPayload(meta: AttachmentMeta): Promise<KnowledgeRefPayload | undefined> {
  const scope = meta.kbScope
  if (!scope) return undefined
  const folderName = meta.name || meta.path.replace(/^kb:\/\/(project|global)\//, '')
  if (!folderName) return undefined

  const cached = meta.chipId ? chipContents.get(meta.chipId) : undefined
  if (cached) {
    return { scope: cached.scope, folderName: cached.folderName, versionHash: cached.versionHash, content: cached.content }
  }
  const projectRoot = useUIStore.getState().currentWorkspace ?? undefined
  const res = (await ipcClient.invoke('knowledge.read', { scope, projectRoot, folderName }).catch(() => undefined)) as
    | { ok?: boolean; entry?: KnowledgeEntryDetail }
    | undefined
  if (!res?.ok || !res.entry) return undefined
  return {
    scope: res.entry.scope,
    folderName: res.entry.folderName,
    versionHash: res.entry.versionHash,
    content: res.entry.rawContent || res.entry.content,
  }
}

/** Panel → composer hand-off: "quote into this message" parks the entry here; the composer picks it up. */
interface KbComposerInsertState {
  pending: { scope: KnowledgeScope; folderName: string; projectRoot?: string; nonce: number } | null
  requestInsert: (scope: KnowledgeScope, folderName: string, projectRoot?: string) => void
  consume: () => void
}

export const useKbComposerInsert = create<KbComposerInsertState>((set) => ({
  pending: null,
  requestInsert: (scope, folderName, projectRoot) =>
    set({ pending: { scope, folderName, projectRoot, nonce: Date.now() } }),
  consume: () => set({ pending: null }),
}))
