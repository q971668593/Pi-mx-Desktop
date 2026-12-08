// Mounts the knowledge editor dialog at app level. Saving refreshes every open panel via epoch.

import { useKnowledgeEditorStore } from './knowledge-editor-store'
import { KnowledgeEditor } from './knowledge-editor'

export function KnowledgeEditorHost() {
  const seed = useKnowledgeEditorStore((s) => s.seed)
  const closeEditor = useKnowledgeEditorStore((s) => s.closeEditor)
  const notifySaved = useKnowledgeEditorStore((s) => s.notifySaved)

  if (!seed) return null
  return <KnowledgeEditor seed={seed} onClose={closeEditor} onSaved={(meta) => notifySaved(meta)} />
}

export default KnowledgeEditorHost
