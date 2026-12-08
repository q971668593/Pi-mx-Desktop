// Global editor-open state for the knowledge base: any surface (panel, plan-mode tool row,
// future quote cards) can open the ingest dialog without owning the panel itself.

import { create } from 'zustand'
import type { KnowledgeEditorSeed } from './knowledge-editor'
import type { KnowledgeEntryMeta } from '@shared/knowledge-base'

interface KnowledgeEditorState {
  seed: KnowledgeEditorSeed | null
  /** bumped whenever an entry is saved — panels listen and refresh their lists. */
  epoch: number
  openEditor: (seed: KnowledgeEditorSeed) => void
  closeEditor: () => void
  notifySaved: (meta: KnowledgeEntryMeta) => void
}

export const useKnowledgeEditorStore = create<KnowledgeEditorState>((set) => ({
  seed: null,
  epoch: 0,
  openEditor: (seed) => set({ seed }),
  closeEditor: () => set({ seed: null }),
  notifySaved: () => set((s) => ({ seed: null, epoch: s.epoch + 1 })),
}))
