// Knowledge entry editor: new / edit / ingest dialog. Name = folder name = the one-line list title.
// Save always rewrites the frontmatter block; body keeps whatever the user wrote verbatim.

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Upload } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import { toast } from 'sonner'
import type { KnowledgeEntryDetail, KnowledgeEntryMeta, KnowledgeScope } from '@shared/knowledge-base'

export type KnowledgeEditorSeed =
  | { mode: 'new'; scope: KnowledgeScope; projectRoot?: string }
  | { mode: 'edit'; scope: KnowledgeScope; projectRoot?: string; detail: KnowledgeEntryDetail }
  | {
      mode: 'ingest'
      scope: KnowledgeScope
      projectRoot?: string
      /** Prefilled body, e.g. plan content handed over from plan-mode. */
      body: string
      name?: string
      source?: string
    }

export function KnowledgeEditor({
  seed,
  onClose,
  onSaved,
}: {
  seed: KnowledgeEditorSeed
  onClose: () => void
  onSaved: (meta: KnowledgeEntryMeta) => void
}) {
  const { t } = useTranslation('knowledge')
  const editing = seed.mode === 'edit' ? seed.detail : null
  const [name, setName] = useState(
    seed.mode === 'edit' ? seed.detail.folderName : seed.mode === 'ingest' ? (seed.name ?? '') : '',
  )
  const [scope, setScope] = useState<KnowledgeScope>(seed.scope)
  const [tags, setTags] = useState(editing?.tags.join(', ') ?? '')
  const [summary, setSummary] = useState(editing?.summary ?? '')
  const [body, setBody] = useState(() => {
    if (seed.mode === 'edit') return seed.detail.content
    if (seed.mode === 'ingest') return seed.body
    return ''
  })
  const [conflict, setConflict] = useState(false)
  const [busy, setBusy] = useState(false)
  const canPickProject = !!seed.projectRoot

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const doSave = async (overwrite: boolean) => {
    const trimmed = name.trim()
    if (!trimmed || busy) return
    setBusy(true)
    const res = await ipcClient.invoke('knowledge.save', {
      scope,
      projectRoot: scope === 'project' ? seed.projectRoot : undefined,
      folderName: trimmed,
      body,
      tags: tags
        .split(/[,，]/)
        .map((v) => v.trim())
        .filter(Boolean),
      summary: summary.trim(),
      conflict: overwrite ? 'overwrite' : seed.mode === 'edit' ? 'overwrite' : 'fail',
      renameFrom: seed.mode === 'edit' && seed.detail.folderName !== trimmed ? seed.detail.folderName : undefined,
      source: seed.mode === 'ingest' ? seed.source : undefined,
    })
    setBusy(false)
    if (res.ok) {
      toast.success(t('editor.saved'))
      onSaved(res.entry)
    } else if (res.error === 'already_exists') {
      setConflict(true)
    } else if (res.error === 'invalid_folder_name') {
      toast.error(res.message ?? t('error.saveFailed'))
    } else {
      toast.error(t('error.saveFailed'), { description: res.message ?? res.error })
    }
  }

  const importMarkdown = async () => {
    const picked = (await ipcClient.invoke('dialog:openFiles', { multiple: false }).catch(() => null)) as
      | { paths?: string[] }
      | null
    const path = picked?.paths?.[0]
    if (!path) return
    setBusy(true)
    const res = await ipcClient.invoke('knowledge.import', {
      scope,
      projectRoot: scope === 'project' ? seed.projectRoot : undefined,
      markdownFile: path,
      folderName: name.trim() || undefined,
      conflict: 'fail',
    })
    setBusy(false)
    if (res.ok) {
      toast.success(t('editor.saved'))
      onSaved(res.entry)
    } else if (res.error === 'already_exists') {
      setConflict(true)
    } else {
      toast.error(t('error.saveFailed'), { description: res.message ?? res.error })
    }
  }

  const importFolder = async () => {
    const picked = await ipcClient.invoke('dialog:openDirectory', {}).catch(() => null)
    if (!picked?.path) return
    setBusy(true)
    const res = await ipcClient.invoke('knowledge.import', {
      scope,
      projectRoot: scope === 'project' ? seed.projectRoot : undefined,
      sourceDir: String(picked.path),
      folderName: name.trim() || undefined,
      conflict: 'fail',
    })
    setBusy(false)
    if (res.ok) {
      if (res.needsReadme) toast.message(t('editor.needsReadme'))
      toast.success(t('editor.saved'))
      onSaved(res.entry)
    } else if (res.error === 'already_exists') {
      setConflict(true)
    } else {
      toast.error(t('error.saveFailed'), { description: res.message ?? res.error })
    }
  }

  return createPortal(
    <div
      className="overlay-backdrop electron-no-drag fixed inset-0 z-[600] flex items-center justify-center bg-black/40 p-4"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="overlay-panel flex max-h-[85vh] w-full max-w-lg flex-col rounded-lg border border-border bg-popover text-popover-foreground shadow-xl">
        <div className="border-b border-border px-4 py-3">
          <h2 className="text-base font-semibold text-foreground">
            {seed.mode === 'edit' ? t('editor.editTitle') : seed.mode === 'ingest' ? t('editor.ingestTitle') : t('editor.newTitle')}
          </h2>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-3">
          <label className="mb-1 block text-[12px] text-muted-foreground">{t('editor.name')}</label>
          <input
            autoFocus
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              setConflict(false)
            }}
            placeholder={t('editor.namePlaceholder')}
            className="mb-1 h-8 w-full rounded-md border border-border bg-background px-2 text-[13px] outline-none focus:border-primary/50"
          />
          <div className="mb-3 text-[11px] text-muted-foreground/70">{t('editor.nameHint')}</div>

          {seed.mode !== 'edit' ? (
            <>
              <label className="mb-1 block text-[12px] text-muted-foreground">{t('editor.targetScope')}</label>
              <div className="mb-3 flex rounded-md border border-border p-0.5 text-[12px]">
                {(['project', 'global'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={s === 'project' && !canPickProject}
                    className={cn(
                      'flex-1 rounded px-2 py-1 transition-colors',
                      scope === s ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:text-foreground',
                      s === 'project' && !canPickProject && 'cursor-not-allowed opacity-40',
                    )}
                    onClick={() => setScope(s)}
                  >
                    {s === 'project' ? t('editor.targetProject') : t('editor.targetGlobal')}
                  </button>
                ))}
              </div>
            </>
          ) : null}

          <label className="mb-1 block text-[12px] text-muted-foreground">{t('editor.tags')}</label>
          <input
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            placeholder={t('editor.tagsPlaceholder')}
            className="mb-3 h-8 w-full rounded-md border border-border bg-background px-2 text-[13px] outline-none focus:border-primary/50"
          />

          <label className="mb-1 block text-[12px] text-muted-foreground">{t('editor.summary')}</label>
          <input
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder={t('editor.summaryPlaceholder')}
            className="mb-3 h-8 w-full rounded-md border border-border bg-background px-2 text-[13px] outline-none focus:border-primary/50"
          />

          <label className="mb-1 block text-[12px] text-muted-foreground">{t('editor.body')}</label>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={t('editor.bodyPlaceholder')}
            spellCheck={false}
            className="h-48 w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 font-mono text-[12px] leading-relaxed outline-none focus:border-primary/50"
          />

          {conflict ? (
            <div className="mt-2 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[12px] text-amber-700 dark:text-amber-300">
              {t('editor.conflictExists')}
            </div>
          ) : null}
        </div>
        <div className="flex items-center gap-2 border-t border-border px-4 py-3">
          {seed.mode === 'new' ? (
            <>
              <button
                type="button"
                className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[12px] text-muted-foreground hover:bg-accent"
                onClick={() => void importMarkdown()}
                disabled={busy}
              >
                <Upload size={12} />
                {t('editor.importMd')}
              </button>
              <button
                type="button"
                className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[12px] text-muted-foreground hover:bg-accent"
                onClick={() => void importFolder()}
                disabled={busy}
              >
                <Upload size={12} />
                {t('editor.importFolder')}
              </button>
            </>
          ) : null}
          <div className="flex-1" />
          <button type="button" className="rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-accent" onClick={onClose}>
            {t('editor.cancel')}
          </button>
          <button
            type="button"
            disabled={busy || !name.trim()}
            className="rounded-md bg-primary px-3 py-1.5 text-sm text-white hover:bg-primary/90 disabled:opacity-50"
            onClick={() => void doSave(conflict || seed.mode === 'edit')}
          >
            {busy ? t('editor.saving') : conflict ? t('editor.conflictNewVersion') : t('editor.save')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
