import { useCallback, useEffect, useRef, useState } from 'react'
import { ipcClient } from '@renderer/lib/ipc-client'
import { replaceComposerFileToken, type ComposerFileToken } from './composer-file-search'
import { extractComposerKbToken } from './composer-kb-search'
import { loadKbChip } from '@renderer/features/knowledge/kb-composer'
import type { KnowledgeEntryMeta } from '@shared/knowledge-base'
import type { KnowledgeListResponse } from '@shared/ipc-contract'

interface UseComposerKbSearchOptions {
  editorRef: React.RefObject<HTMLDivElement | null>
  revision: number
  workspaceRoot: string | null
  enabled: boolean
  onAccepted: () => void
}

/**
 * `/kb` search: token-driven, debounced, searches project + global together (the picker rows
 * carry a scope badge). Accepting an entry reads its README, caches the content under the
 * chip's id and replaces the token with a kb chip.
 */
export function useComposerKbSearch({
  editorRef,
  revision,
  workspaceRoot,
  enabled,
  onAccepted,
}: UseComposerKbSearchOptions) {
  const [token, setToken] = useState<ComposerFileToken | null>(null)
  const [entries, setEntries] = useState<KnowledgeEntryMeta[]>([])
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [loading, setLoading] = useState(false)
  const [dismissedKey, setDismissedKey] = useState<string | null>(null)
  const [settledKey, setSettledKey] = useState<string | null>(null)
  const [selectionRevision, setSelectionRevision] = useState(0)
  const requestSequence = useRef(0)
  const previousTokenKey = useRef<string | null>(null)
  const activeToken = useRef<ComposerFileToken | null>(null)
  const workspaceRef = useRef(workspaceRoot)
  workspaceRef.current = workspaceRoot

  useEffect(() => {
    const onSelectionChange = () => {
      const el = editorRef.current
      const selection = window.getSelection()
      if (el && selection?.anchorNode && el.contains(selection.anchorNode)) {
        setSelectionRevision((value) => value + 1)
      }
    }
    const onWindowBlur = () => setSelectionRevision((value) => value + 1)
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [editorRef])

  useEffect(() => {
    const next = enabled && editorRef.current ? extractComposerKbToken(editorRef.current) : null
    activeToken.current = next
    setToken((current) => (current?.key === next?.key ? current : next))
    if (next?.key !== previousTokenKey.current) {
      previousTokenKey.current = next?.key ?? null
      setSelectedIdx(0)
      setSettledKey(null)
    }
    if (!next || next.key !== dismissedKey) setDismissedKey(null)
    if (!next) {
      requestSequence.current += 1
      setEntries([])
      setLoading(false)
    }
  }, [dismissedKey, editorRef, enabled, revision, selectionRevision])

  useEffect(() => {
    if (!token || token.key === dismissedKey || !enabled) return
    const sequence = ++requestSequence.current
    setLoading(true)
    const timer = window.setTimeout(() => {
      void ipcClient
        .invoke('knowledge.list', {
          projectRoot: workspaceRef.current ?? undefined,
          query: token.query || undefined,
          scopes: ['project', 'global'],
        })
        .then((response) => {
          if (sequence !== requestSequence.current) return
          const res = response as KnowledgeListResponse | undefined
          setEntries(res?.ok ? (res.entries || []).slice(0, 30) : [])
          setSettledKey(res?.ok ? token.key : null)
          setLoading(false)
        })
        .catch(() => {
          if (sequence !== requestSequence.current) return
          setEntries([])
          setSettledKey(null)
          setLoading(false)
        })
    }, 120)
    return () => window.clearTimeout(timer)
  }, [dismissedKey, enabled, token])

  const dismiss = useCallback(() => {
    requestSequence.current += 1
    setDismissedKey(token?.key ?? null)
    setEntries([])
    setSettledKey(null)
    setLoading(false)
  }, [token])

  const acceptEntry = useCallback(
    (entry: KnowledgeEntryMeta) => {
      const el = editorRef.current
      const currentToken = activeToken.current
      if (!el || !currentToken) return
      const finish = () => {
        onAccepted()
        setEntries([])
        setSelectedIdx(0)
        previousTokenKey.current = null
        setToken(null)
        setDismissedKey(null)
      }
      void loadKbChip(entry.scope, workspaceRef.current ?? undefined, entry.folderName).then((meta) => {
        if (!meta || !el.isConnected) return finish()
        replaceComposerFileToken(el, currentToken, meta)
        finish()
      })
    },
    [editorRef, onAccepted],
  )

  const acceptSelected = useCallback(() => {
    const entry = entries[selectedIdx]
    if (entry) acceptEntry(entry)
  }, [acceptEntry, entries, selectedIdx])

  const show = Boolean(
    enabled &&
      token &&
      token.key !== dismissedKey &&
      (loading || entries.length > 0 || settledKey === token.key),
  )

  return { show, loading, entries, selectedIdx, setSelectedIdx, acceptEntry, acceptSelected, dismiss, token }
}
