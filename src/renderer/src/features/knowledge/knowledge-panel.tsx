// Knowledge base panel: flat one-line-per-folder list, README reading, ingest/copy/export.
// Browse/search degrade gracefully — a missing or unconfigured library never crashes the panel,
// it surfaces a setup card instead.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  Archive,
  BookOpen,
  ChevronLeft,
  Copy,
  CloudDownload,
  FileText,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
  MessageSquarePlus,
} from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import { useUIStore } from '@renderer/stores/ui-store'
import { OverlayScrollHost } from '@renderer/components/ui/overlay-scrollbar'
import { ConfirmDialog } from '@renderer/features/settings/confirm-dialog'
import {
  contextMenuDangerItemClass,
  contextMenuItemClass,
  contextMenuPanelClass,
  useContextMenuPlacement,
  useDismissContextMenu,
} from '@renderer/features/workspace/context-menu-shared'
import { ipcClient } from '@renderer/lib/ipc-client'
import { toast } from 'sonner'
import MarkdownView from '@renderer/features/timeline/markdown-view'
import type { KnowledgeEntryMeta, KnowledgeScope } from '@shared/knowledge-base'
import type { KnowledgeRootInfo } from '@shared/ipc-contract'
import type { KnowledgeEditorSeed } from './knowledge-editor'
import { useKnowledgeEditorStore } from './knowledge-editor-store'
import { useKbComposerInsert } from './kb-composer'

type View = { kind: 'list' } | { kind: 'read'; meta: KnowledgeEntryMeta }

interface EntriesState {
  loading: boolean
  entries: KnowledgeEntryMeta[]
  roots: Partial<Record<KnowledgeScope, KnowledgeRootInfo>>
  error?: string
}

export function KnowledgePanel() {
  const { t } = useTranslation('knowledge')
  const workspace = useUIStore((s) => s.currentWorkspace)
  const projectRoot = workspace ?? undefined

  const [view, setView] = useState<View>({ kind: 'list' })
  const [scope, setScope] = useState<KnowledgeScope>(projectRoot ? 'project' : 'global')
  const [query, setQuery] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [state, setState] = useState<EntriesState>({ loading: true, entries: [], roots: {} })
  const editorSeed = useKnowledgeEditorStore((s) => s.seed)
  const editorEpoch = useKnowledgeEditorStore((s) => s.epoch)
  const setEditorSeed = useKnowledgeEditorStore((s) => s.openEditor)
  const [menu, setMenu] = useState<{ x: number; y: number; entry: KnowledgeEntryMeta } | null>(null)
  const [confirm, setConfirm] = useState<
    | { kind: 'delete'; entry: KnowledgeEntryMeta }
    | { kind: 'archive'; entry: KnowledgeEntryMeta }
    | { kind: 'copy'; entry: KnowledgeEntryMeta; conflict: boolean; includeFiles: boolean }
    | null
  >(null)
  const listEpochRef = useRef(0)

  const searching = query.trim().length > 0

  const refresh = useCallback(async () => {
    const epoch = ++listEpochRef.current
    setState((prev) => ({ ...prev, loading: true }))
    try {
      // While searching, ask both libraries in one round-trip; browsing stays scoped to the toggle.
      const res = await ipcClient.invoke('knowledge.list', {
        projectRoot,
        query: query.trim() || undefined,
        includeArchived: showArchived,
        scopes: searching ? ['project', 'global'] : [scope],
      })
      if (epoch !== listEpochRef.current) return
      if (res.ok) {
        setState({ loading: false, entries: res.entries, roots: res.roots })
      } else {
        setState({ loading: false, entries: [], roots: res.roots ?? {}, error: res.message ?? res.error })
      }
    } catch (error) {
      if (epoch !== listEpochRef.current) return
      setState({ loading: false, entries: [], roots: {}, error: error instanceof Error ? error.message : String(error) })
    }
  }, [projectRoot, query, showArchived, scope, searching])

  useEffect(() => {
    const handle = window.setTimeout(() => void refresh(), searching ? 250 : 0)
    return () => window.clearTimeout(handle)
  }, [refresh, searching])

  useEffect(() => {
    if (editorEpoch > 0) void refresh()
  }, [editorEpoch, refresh])

  // workspace arriving later flips the initial scope choice once
  const initialScopeDone = useRef(!!projectRoot)
  useEffect(() => {
    if (!initialScopeDone.current && projectRoot) {
      initialScopeDone.current = true
      setScope('project')
    }
  }, [projectRoot])

  const openEntry = useCallback(async (meta: KnowledgeEntryMeta) => {
    const res = await ipcClient.invoke('knowledge.read', {
      scope: meta.scope,
      projectRoot: meta.scope === 'project' ? projectRoot : undefined,
      folderName: meta.folderName,
      archived: meta.archived,
    })
    if (res.ok) {
      setView({ kind: 'read', meta: res.entry })
    } else {
      toast.error(t('error.loadFailed'), { description: res.message ?? res.error })
    }
  }, [projectRoot, t])

  const afterMutation = useCallback(() => {
    void refresh()
    if (view.kind === 'read') setView({ kind: 'list' })
  }, [refresh, view])

  const visibleEntries = useMemo(() => {
    if (searching) return state.entries
    // server already scoped it, but re-filter defensively since scopes can interleave
    return state.entries.filter((e) => e.scope === scope)
  }, [state.entries, searching, scope])

  const globalRoot = state.roots.global
  const globalNeedsSetup = !globalRoot?.root && (scope === 'global' || searching)
  const projectRootInfo = state.roots.project
  const projectNeedsSetup = searching && !projectRoot && !projectRootInfo?.root

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* header */}
      <div className="flex items-center gap-1 border-b border-border px-3 py-2">
        {view.kind === 'read' ? (
          <button
            type="button"
            className="flex items-center gap-1 rounded px-1.5 py-1 text-[12px] text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            onClick={() => setView({ kind: 'list' })}
          >
            <ChevronLeft size={13} />
            {t('reader.back')}
          </button>
        ) : (
          <>
            <ScopeToggle
              scope={scope}
              onChange={setScope}
              projectAvailable={!!projectRoot}
              t={t}
            />
            <div className="relative flex-1">
              <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={projectRoot ? t('search.placeholderBoth') : t('search.placeholder')}
                className="h-7 w-full rounded-md border border-border bg-background pl-7 pr-6 text-[12px] outline-none placeholder:text-muted-foreground/60 focus:border-primary/50"
              />
              {query ? (
                <button
                  type="button"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  onClick={() => setQuery('')}
                >
                  <X size={12} />
                </button>
              ) : null}
            </div>
          </>
        )}
        <button
          type="button"
          title={t('list.refresh')}
          className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          onClick={() => void refresh()}
        >
          <RefreshCw size={13} />
        </button>
        {view.kind === 'list' ? (
          <button
            type="button"
            title={t('list.newEntry')}
            className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            onClick={() => setEditorSeed({ mode: 'new', scope, projectRoot })}
          >
            <Plus size={14} />
          </button>
        ) : null}
      </div>

      {/* body */}
      {view.kind === 'read' ? (
        <KnowledgeReader
          meta={view.meta}
          projectRoot={projectRoot}
          onEdit={() => {
            if (view.kind !== 'read') return
            const m = view.meta
            void (async () => {
              const res = await ipcClient.invoke('knowledge.read', {
                scope: m.scope,
                projectRoot: m.scope === 'project' ? projectRoot : undefined,
                folderName: m.folderName,
                archived: m.archived,
              })
              if (res.ok) {
                setEditorSeed({ mode: 'edit', scope: m.scope, projectRoot, detail: res.entry })
              } else {
                toast.error(t('error.loadFailed'), { description: res.message ?? res.error })
              }
            })()
          }}
          onMutated={afterMutation}
          onMenu={(x, y, entry) => setMenu({ x, y, entry })}
          t={t}
        />
      ) : (
        <OverlayScrollHost className="flex-1">
          <div className="px-2 py-1">
            {state.loading && visibleEntries.length === 0 ? (
              <div className="px-3 py-6 text-center text-[12px] text-muted-foreground">…</div>
            ) : null}

            {!state.loading && globalNeedsSetup ? (
              <GlobalSetupCard root={globalRoot} t={t} onDone={() => void refresh()} />
            ) : null}

            {!state.loading && !globalNeedsSetup && visibleEntries.length === 0 ? (
              <div className="px-3 py-8 text-center">
                <BookOpen size={22} className="mx-auto mb-2 text-muted-foreground/50" />
                <div className="text-[12px] text-muted-foreground">
                  {searching ? t('search.noResults') : t('list.empty')}
                </div>
                <div className="mt-1 text-[11px] text-muted-foreground/70">
                  {searching
                    ? t('search.tryOther')
                    : scope === 'project'
                      ? t('list.emptyProjectHint')
                      : t('list.emptyGlobalHint')}
                </div>
                {!searching ? (
                  <div className="mt-3 flex items-center justify-center gap-2">
                    <button
                      type="button"
                      className="rounded-md border border-border px-2.5 py-1 text-[12px] text-foreground hover:bg-accent"
                      onClick={() => setEditorSeed({ mode: 'new', scope, projectRoot })}
                    >
                      {t('list.newEntry')}
                    </button>
                  </div>
                ) : null}
                {projectNeedsSetup ? (
                  <div className="mt-2 text-[11px] text-muted-foreground/70">{t('list.browseGlobal')}</div>
                ) : null}
              </div>
            ) : null}

            {visibleEntries.map((entry) => (
              <KnowledgeRow
                key={`${entry.scope}:${entry.archived ? 'a' : ''}${entry.folderName}`}
                entry={entry}
                searching={searching}
                query={query}
                onOpen={() => void openEntry(entry)}
                onMenu={(x, y) => setMenu({ x, y, entry })}
                t={t}
              />
            ))}
          </div>
        </OverlayScrollHost>
      )}

      {/* entry context menu */}
      {menu ? (
        <KnowledgeEntryMenu
          menu={menu}
          projectRoot={projectRoot}
          onClose={() => setMenu(null)}
          onRefresh={() => void refresh()}
          onView={() => {
            void openEntry(menu.entry)
            setMenu(null)
          }}
          onCopy={(conflict, includeFiles) => setConfirm({ kind: 'copy', entry: menu.entry, conflict, includeFiles })}
          onConfirm={(kind) => {
            setConfirm(kind === 'delete'
              ? { kind: 'delete', entry: menu.entry }
              : { kind: 'archive', entry: menu.entry })
            setMenu(null)
          }}
          afterMutation={afterMutation}
          setEditorSeed={setEditorSeed}
          t={t}
        />
      ) : null}

      {/* confirm dialogs */}
      <ConfirmDialog
        open={confirm?.kind === 'delete'}
        destructive
        title={t('delete.confirmTitle')}
        message={t('delete.confirmDesc', { name: confirm?.kind === 'delete' ? confirm.entry.folderName : '' })}
        confirmLabel={t('delete.confirm')}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm?.kind !== 'delete') return
          const entry = confirm.entry
          void (async () => {
            const res = await ipcClient.invoke('knowledge.delete', {
              scope: entry.scope,
              projectRoot: entry.scope === 'project' ? projectRoot : undefined,
              folderName: entry.folderName,
              archived: entry.archived,
            })
            if (res.ok) afterMutation()
            else toast.error(t('error.generic'), { description: res.message ?? res.error })
          })()
          setConfirm(null)
        }}
      />
      <ConfirmDialog
        open={confirm?.kind === 'archive'}
        title={t('archive.confirmTitle')}
        message={t('archive.confirmDesc')}
        confirmLabel={t('reader.archive')}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm?.kind !== 'archive') return
          const entry = confirm.entry
          void (async () => {
            const res = await ipcClient.invoke('knowledge.archive', {
              scope: entry.scope,
              projectRoot: entry.scope === 'project' ? projectRoot : undefined,
              folderName: entry.folderName,
              archived: !entry.archived,
            })
            if (res.ok) {
              toast.success(entry.archived ? t('archive.restored') : t('archive.done'))
              afterMutation()
            } else toast.error(t('error.generic'), { description: res.message ?? res.error })
          })()
          setConfirm(null)
        }}
      />
      {confirm?.kind === 'copy' ? (
        <CopyConfirmDialog
          entry={confirm.entry}
          initialConflict={confirm.conflict}
          initialIncludeFiles={confirm.includeFiles}
          projectRoot={projectRoot}
          onClose={() => setConfirm(null)}
          onDone={() => {
            setConfirm(null)
            void refresh()
          }}
          t={t}
        />
      ) : null}

    </div>
  )
}

function ScopeToggle({
  scope,
  onChange,
  projectAvailable,
  t,
}: {
  scope: KnowledgeScope
  onChange: (s: KnowledgeScope) => void
  projectAvailable: boolean
  t: (key: string) => string
}) {
  return (
    <div className="flex shrink-0 rounded-md border border-border p-0.5 text-[11px]">
      {(['project', 'global'] as const).map((s) => (
        <button
          key={s}
          type="button"
          disabled={s === 'project' && !projectAvailable}
          title={s === 'project' && !projectAvailable ? t('copy.needWorkspace') : undefined}
          className={cn(
            'rounded px-2 py-0.5 transition-colors',
            scope === s ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:text-foreground',
            s === 'project' && !projectAvailable && 'cursor-not-allowed opacity-40',
          )}
          onClick={() => onChange(s)}
        >
          {t(`scope.${s}`)}
        </button>
      ))}
    </div>
  )
}

function KnowledgeRow({
  entry,
  searching,
  query,
  onOpen,
  onMenu,
  t,
}: {
  entry: KnowledgeEntryMeta
  searching: boolean
  query: string
  onOpen: () => void
  onMenu: (x: number, y: number) => void
  t: (key: string) => string
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      className="group flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent/60"
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen()
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        onMenu(e.clientX, e.clientY)
      }}
    >
      <FileText size={14} className="shrink-0 text-muted-foreground/70" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <HighlightText text={entry.folderName} query={searching ? query : ''} className="truncate text-[13px] text-foreground" />
          {searching ? (
            <span className="shrink-0 rounded border border-border px-1 py-px text-[10px] text-muted-foreground">
              {t(`scope.${entry.scope}`)}
            </span>
          ) : null}
          {entry.archived ? (
            <span className="shrink-0 rounded border border-border px-1 py-px text-[10px] text-muted-foreground/70">
              {t('list.archived')}
            </span>
          ) : null}
          {entry.readmeMissing ? (
            <span className="shrink-0 rounded border border-amber-500/40 px-1 py-px text-[10px] text-amber-600 dark:text-amber-400">
              README
            </span>
          ) : null}
        </div>
        {entry.summary ? (
          <HighlightText text={entry.summary} query={searching ? query : ''} className="mt-0.5 truncate text-[11px] text-muted-foreground" />
        ) : null}
      </div>
      <button
        type="button"
        className="shrink-0 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100"
        onClick={(e) => {
          e.stopPropagation()
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
          onMenu(rect.left, rect.bottom + 4)
        }}
      >
        <MoreHorizontal size={14} />
      </button>
    </div>
  )
}

function HighlightText({ text, query, className }: { text: string; query: string; className?: string }) {
  const trimmed = query.trim()
  if (!trimmed) return <div className={className}>{text}</div>
  const idx = text.toLowerCase().indexOf(trimmed.toLowerCase())
  if (idx < 0) return <div className={className}>{text}</div>
  return (
    <div className={className}>
      {text.slice(0, idx)}
      <mark className="rounded-sm bg-amber-500/25 px-0 text-inherit">{text.slice(idx, idx + trimmed.length)}</mark>
      {text.slice(idx + trimmed.length)}
    </div>
  )
}

function KnowledgeReader({
  meta,
  projectRoot,
  onEdit,
  onMutated,
  onMenu,
  t,
}: {
  meta: KnowledgeEntryMeta & { body?: string }
  projectRoot?: string
  onEdit: () => void
  onMutated: () => void
  onMenu: (x: number, y: number, entry: KnowledgeEntryMeta) => void
  t: (key: string, options?: Record<string, unknown>) => string
}) {
  const body = 'content' in meta ? (meta as { content?: string }).content : undefined
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b border-border/60 px-3 py-1.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[13px] font-medium text-foreground">{meta.folderName}</span>
            <span className="shrink-0 rounded border border-border px-1 py-px text-[10px] text-muted-foreground">
              {t(`scope.${meta.scope}`)}
            </span>
          </div>
          {meta.tags.length > 0 ? (
            <div className="mt-0.5 flex flex-wrap items-center gap-1">
              
              {meta.tags.map((tag) => (
                <span key={tag} className="rounded border border-border px-1 py-px text-[10px] text-muted-foreground">
                  {tag}
                </span>
              ))}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          title={t('reader.quote')}
          className="inline-flex h-6 items-center gap-1 rounded border border-border/70 px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          onClick={() => useKbComposerInsert.getState().requestInsert(meta.scope, meta.folderName, projectRoot)}
        >
          <MessageSquarePlus size={12} />
          <span>{t('reader.quote')}</span>
        </button>
        <button
          type="button"
          title={t('reader.rename')}
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          onClick={onEdit}
        >
          <Pencil size={13} />
        </button>
        <button
          type="button"
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          onClick={(e) => {
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
            onMenu(rect.left, rect.bottom + 4, meta)
          }}
        >
          <MoreHorizontal size={14} />
        </button>
      </div>
      <OverlayScrollHost className="flex-1">
        <div className="px-3 py-2">
          {meta.readmeMissing ? (
            <div className="py-6 text-center">
              <FileText size={20} className="mx-auto mb-2 text-muted-foreground/50" />
              <div className="text-[12px] text-foreground">{t('reader.readmeMissing')}</div>
              <div className="mt-1 text-[11px] text-muted-foreground">{t('reader.readmeMissingDesc')}</div>
              <button
                type="button"
                className="mt-3 rounded-md border border-border px-2.5 py-1 text-[12px] hover:bg-accent"
                onClick={onEdit}
              >
                {t('list.newEntry')}
              </button>
            </div>
          ) : meta.readmeTooLarge ? (
            <div className="py-6 text-center">
              <div className="text-[12px] text-foreground">{t('reader.readmeTooLarge')}</div>
              <div className="mt-1 text-[11px] text-muted-foreground">{t('reader.readmeTooLargeDesc')}</div>
            </div>
          ) : body !== undefined ? (
            <MarkdownView className="text-[13px]" baseDirectory={meta.dirPath}>
              {body}
            </MarkdownView>
          ) : null}
        </div>
      </OverlayScrollHost>
    </div>
  )
}

function KnowledgeEntryMenu({
  menu,
  projectRoot,
  onClose,
  onRefresh,
  onView,
  onCopy,
  onConfirm,
  afterMutation,
  setEditorSeed,
  t,
}: {
  menu: { x: number; y: number; entry: KnowledgeEntryMeta }
  projectRoot?: string
  onClose: () => void
  onRefresh: () => void
  onView: () => void
  onCopy: (conflict: boolean, includeFiles: boolean) => void
  onConfirm: (kind: 'delete' | 'archive') => void
  afterMutation: () => void
  setEditorSeed: (seed: KnowledgeEditorSeed) => void
  t: (key: string, options?: Record<string, unknown>) => string
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const pos = useContextMenuPlacement(true, menu, panelRef)
  useDismissContextMenu(true, panelRef, onClose)
  const entry = menu.entry
  const canCopyToProject = entry.scope === 'global' && !!projectRoot
  const canCopyToGlobal = entry.scope === 'project'

  const item = (label: string, icon: React.ReactNode, onClick: () => void, danger = false) => (
    <button
      type="button"
      className={danger ? contextMenuDangerItemClass : contextMenuItemClass}
      onClick={() => {
        onClose()
        onClick()
      }}
    >
      {icon}
      {label}
    </button>
  )

  return createPortal(
    <div
      ref={panelRef}
      className={contextMenuPanelClass}
      style={{
        left: pos?.left ?? menu.x,
        top: pos?.top ?? menu.y,
        visibility: pos ? 'visible' : 'hidden',
      }}
    >
      {item(t('reader.back'), <BookOpen size={14} />, onView)}
      {canCopyToProject
        ? item(t('copy.toProject'), <Copy size={14} />, () => void doCopy(false))
        : null}
      {canCopyToGlobal
        ? item(t('copy.toGlobal'), <Copy size={14} />, () => void doCopy(false))
        : null}
      {item(t('export.choose'), <CloudDownload size={14} />, () => void doExport())}
      {item(t('list.openLocation'), <FolderOpen size={14} />, () => void doOpenLocation())}
      {item(
        entry.archived ? t('reader.restore') : t('reader.archive'),
        <Archive size={14} />,
        () => onConfirm('archive'),
      )}
      {item(t('reader.delete'), <Trash2 size={14} />, () => onConfirm('delete'), true)}
    </div>,
    document.body,
  )

  async function doCopy(conflictOverwrite: boolean) {
    const includeFiles = entry.scope === 'global' // default policy: global→project carries files
    const res = await ipcClient.invoke('knowledge.copy', {
      from: {
        scope: entry.scope,
        projectRoot: entry.scope === 'project' ? projectRoot : undefined,
        folderName: entry.folderName,
        archived: entry.archived,
      },
      toScope: entry.scope === 'global' ? 'project' : 'global',
      toProjectRoot: entry.scope === 'global' ? projectRoot : undefined,
      includeFiles,
      conflict: conflictOverwrite ? 'overwrite' : 'fail',
    })
    if (res.ok) {
      toast.success(t('copy.done'))
      onRefresh()
    } else if (res.error === 'already_exists') {
      onCopy(true, includeFiles)
    } else {
      toast.error(t('error.generic'), { description: res.message ?? res.error })
    }
  }

  async function doExport() {
    const picked = await ipcClient.invoke('dialog:openDirectory', {}).catch(() => null)
    if (!picked?.path) return
    const res = await ipcClient.invoke('knowledge.export', {
      scope: entry.scope,
      projectRoot: entry.scope === 'project' ? projectRoot : undefined,
      folderName: entry.folderName,
      archived: entry.archived,
      destinationDir: String(picked.path),
    })
    if (res.ok) {
      toast.success(t('export.done', { path: res.exportedTo }))
    } else if (res.error === 'already_exists') {
      toast.error(t('export.exists'))
    } else {
      toast.error(t('error.generic'), { description: res.message ?? res.error })
    }
  }

  async function doOpenLocation() {
    await ipcClient.invoke('knowledge.openInExplorer', {
      scope: entry.scope,
      projectRoot: entry.scope === 'project' ? projectRoot : undefined,
      folderName: entry.folderName,
      archived: entry.archived,
    })
    void afterMutation
    void setEditorSeed
  }
}

function CopyConfirmDialog({
  entry,
  initialConflict,
  initialIncludeFiles,
  projectRoot,
  onClose,
  onDone,
  t,
}: {
  entry: KnowledgeEntryMeta
  initialConflict: boolean
  initialIncludeFiles: boolean
  projectRoot?: string
  onClose: () => void
  onDone: () => void
  t: (key: string, options?: Record<string, unknown>) => string
}) {
  const [includeFiles, setIncludeFiles] = useState(initialIncludeFiles)
  const toProject = entry.scope === 'global'
  const [busy, setBusy] = useState(false)
  if (!open) return null

  return createPortal(
    <div className="overlay-backdrop electron-no-drag fixed inset-0 z-[600] flex items-center justify-center bg-black/40 p-4" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="overlay-panel w-full max-w-sm rounded-lg border border-border bg-popover p-4 text-popover-foreground shadow-xl">
        <h2 className="mb-1 text-base font-semibold text-foreground">
          {toProject ? t('copy.toProject') : t('copy.toGlobal')}
        </h2>
        <p className="mb-3 text-[13px] text-muted-foreground">{entry.folderName}</p>
        {initialConflict ? (
          <p className="mb-3 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[12px] text-amber-700 dark:text-amber-300">
            {t('copy.conflictExists')}
          </p>
        ) : null}
        <label className="mb-1 flex cursor-pointer items-start gap-2 text-[13px] text-foreground">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={includeFiles}
            onChange={(e) => setIncludeFiles(e.target.checked)}
          />
          <span>
            {t('copy.includeFiles')}
            <span className="block text-[11px] text-muted-foreground">
              {includeFiles ? t('copy.includeFilesHintOn') : t('copy.includeFilesHintOff')}
            </span>
          </span>
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-accent" onClick={onClose}>
            {t('editor.cancel')}
          </button>
          <button
            type="button"
            disabled={busy}
            className="rounded-md bg-primary px-3 py-1.5 text-sm text-white hover:bg-primary/90 disabled:opacity-50"
            onClick={() => {
              setBusy(true)
              void (async () => {
                const res = await ipcClient.invoke('knowledge.copy', {
                  from: {
                    scope: entry.scope,
                    projectRoot: entry.scope === 'project' ? projectRoot : undefined,
                    folderName: entry.folderName,
                    archived: entry.archived,
                  },
                  toScope: toProject ? 'project' : 'global',
                  toProjectRoot: toProject ? projectRoot : undefined,
                  includeFiles,
                  conflict: 'overwrite',
                })
                setBusy(false)
                if (res.ok) {
                  toast.success(t('copy.done'))
                  onDone()
                } else {
                  toast.error(t('error.generic'), { description: res.message ?? res.error })
                  onClose()
                }
              })()
            }}
          >
            {t('copy.confirm')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function GlobalSetupCard({
  root,
  t,
  onDone,
}: {
  root?: KnowledgeRootInfo
  t: (key: string, options?: Record<string, unknown>) => string
  onDone: () => void
}) {
  const [busy, setBusy] = useState(false)
  const unavailable = root?.error && root.error !== 'not-configured'

  const createRecommended = async () => {
    setBusy(true)
    const res = await ipcClient.invoke('knowledge.ensureLibrary', { scope: 'global' })
    setBusy(false)
    if (res.ok) {
      toast.success(t('setup.created'))
      onDone()
    } else {
      toast.error(t('error.generic'), { description: res.message ?? res.error })
    }
  }

  const chooseExisting = async () => {
    const picked = await ipcClient.invoke('dialog:openDirectory', {}).catch(() => null)
    if (!picked?.path) return
    setBusy(true)
    const res = await ipcClient.invoke('knowledge.ensureLibrary', {
      scope: 'global',
      usePath: String(picked.path),
      rememberAsCustom: true,
    })
    setBusy(false)
    if (res.ok) {
      toast.success(t('setup.created'))
      onDone()
    } else {
      toast.error(t('error.generic'), { description: res.message ?? res.error })
    }
  }

  return (
    <div className="mx-1 my-3 rounded-lg border border-border bg-card p-3">
      <div className="flex items-start gap-2">
        <BookOpen size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-foreground">
            {unavailable ? t('setup.unavailable') : t('setup.globalNotConfigured')}
          </div>
          <div className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
            {unavailable ? root?.message ?? t('setup.unavailableDesc') : t('setup.globalNotConfiguredDesc')}
          </div>
          {!unavailable && root?.recommendedPath ? (
            <div className="mt-1.5 break-all text-[11px] text-muted-foreground/70">
              {t('setup.recommendedAt', { path: root.recommendedPath })}
            </div>
          ) : null}
          <div className="mt-2.5 flex flex-wrap gap-2">
            {unavailable ? (
              <button
                type="button"
                disabled={busy}
                className="rounded-md border border-border px-2.5 py-1 text-[12px] hover:bg-accent disabled:opacity-50"
                onClick={onDone}
              >
                {t('setup.retry')}
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                className="rounded-md bg-primary px-2.5 py-1 text-[12px] text-white hover:bg-primary/90 disabled:opacity-50"
                onClick={() => void createRecommended()}
              >
                {t('setup.createRecommended')}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              className="rounded-md border border-border px-2.5 py-1 text-[12px] hover:bg-accent disabled:opacity-50"
              onClick={() => void chooseExisting()}
            >
              {unavailable ? t('setup.rechoose') : t('setup.chooseExisting')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

export default KnowledgePanel
