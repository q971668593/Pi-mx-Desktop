import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { WORKSPACE_TEXT_MAX_BYTES } from '@shared/workspace-preview'
import MarkdownView from '@renderer/features/timeline/markdown-view'
import { guessLangFromPath } from '@renderer/lib/shiki-highlighter'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import { OverlayScrollHost2D } from '@renderer/components/ui/overlay-scrollbar'
import { joinWorkspacePath } from './path-utils'
import { resolveFilePreviewMode } from './file-preview-mode'
import { PREVIEW_MD_MAX_CHARS, PREVIEW_MD_MAX_LINES, PREVIEW_READ_MAX_BYTES } from './file-preview-limits'
import { FileSourcePreview } from './file-source-preview'
import { FileTextEditor } from './file-text-editor'
import { FileImagePreview } from './file-image-preview'
import { FileOfficePreview } from './file-office-preview'
import { FilePreviewFind } from './file-preview-find'
import { useUIStore } from '@renderer/stores/ui-store'
import { getAttachmentKind } from '@renderer/features/composer/attachments'
import { clearFileDraft, getFileDraft, putFileDraft } from './file-edit-guard'
import { normalizeEol, withEolOf } from './file-text-eol'
import { toast } from 'sonner'

type ReadTextFn = (
  p: string,
  opts?: { maxBytes?: number },
) => Promise<{ ok: boolean; content?: string; error?: string; size?: number; truncated?: boolean; revision?: string }>

function FilePreviewScroll({ children, scrollClassName }: { children: ReactNode; scrollClassName?: string }) {
  return (
    <OverlayScrollHost2D
      className="files-preview-scroll-host min-h-0 min-w-0 flex-1"
      scrollClassName={cn('min-h-full', scrollClassName)}
      showRailOnHostHover
    >
      {children}
    </OverlayScrollHost2D>
  )
}

function PlainTextFill({ content }: { content: string }) {
  return (
    <FilePreviewScroll scrollClassName="px-4 py-3">
      <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-foreground">
        {content}
      </pre>
    </FilePreviewScroll>
  )
}

const FILE_MD_FONT_SIZE_KEY = 'pi-desktop:file-md-font-size'
const FILE_MD_FONT_SIZE_MIN = 10
const FILE_MD_FONT_SIZE_MAX = 18
const FILE_MD_FONT_SIZE_DEFAULT = 12

function clampFileMdFontSize(value: number) {
  if (Number.isNaN(value)) return FILE_MD_FONT_SIZE_DEFAULT
  return Math.min(FILE_MD_FONT_SIZE_MAX, Math.max(FILE_MD_FONT_SIZE_MIN, Math.round(value)))
}

/**
 * 保留 markdown 预览中的连续空行：跳过 ``` 围栏代码块，只处理非代码段。
 * 每组连续空行中，第一个空行保留为段落分隔，其余每个空行替换为 `&nbsp;` 独占一行。
 * 例如 "a\n\n\nb"（2 个空行）变成 "a\n\n&nbsp;\n\nb"。
 */
export function preserveBlankLinesForPreview(content: string): string {
  const lines = content.split('\n')
  const out: string[] = []
  let inFence = false
  let segment: string[] = []
  const flushSegment = () => {
    if (segment.length === 0) return
    let text = segment.join('\n')
    text = text.replace(/\n([ \t\r]*\n)+/g, (match) => {
      const nlCount = (match.match(/\n/g) || []).length
      const extras = nlCount - 2
      if (extras <= 0) return match
      return '\n\n' + '&nbsp;\n\n'.repeat(extras)
    })
    out.push(text)
    segment = []
  }
  for (const line of lines) {
    if (line.trimStart().startsWith('```')) {
      flushSegment()
      inFence = !inFence
      out.push(line)
    } else if (inFence) {
      out.push(line)
    } else {
      segment.push(line)
    }
  }
  flushSegment()
  return out.join('\n')
}

// Opaque-origin sandbox: scripts cannot access host APIs; HTTPS preview assets remain available.
const htmlPolicy = "default-src 'none'; script-src 'unsafe-inline' https: data: blob:; style-src 'unsafe-inline' https:; img-src https: data: blob:; font-src https: data:; media-src https: data: blob:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"
const escapeScript = "window.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();parent.postMessage('pi-desktop:exit-file-preview','*')}else if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='f'){e.preventDefault();parent.postMessage('pi-desktop:find-file-preview','*')}},true);window.addEventListener('message',e=>{if(e.data?.type==='pi-desktop:find-in-preview'&&e.data.query)window.find(e.data.query,false,!!e.data.backwards,true)})"

export function FilePreviewRouter({
  workspaceRoot,
  relativePath,
  readText,
  fill = false,
  refreshKey = 0,
  sourceLocation,
  gitDiff,
  onExitExpandedPreview,
}: {
  workspaceRoot: string
  relativePath: string | null
  readText: ReadTextFn
  fill?: boolean
  refreshKey?: number
  sourceLocation?: { line: number } | null
  gitDiff?: { patch: string; staged: boolean; status: string } | null
  onExitExpandedPreview?: () => void
}) {
  const { t } = useTranslation('files')
  const [content, setContent] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [truncated, setTruncated] = useState(false)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [fullReadPath, setFullReadPath] = useState<string | null>(null)
  const [localRefresh, setLocalRefresh] = useState(0)
  const [editing, setEditing] = useState(false)
  const [wordWrap, setWordWrap] = useState(() => { try { return localStorage.getItem('pi-desktop:file-word-wrap') === 'true' } catch { return false } })
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveConflict, setSaveConflict] = useState<{ path: string; revision: string; content: string } | null>(null)
  const [finding, setFinding] = useState(false)
  const [fileMdFontSize, setFileMdFontSize] = useState(() => {
    try {
      const raw = localStorage.getItem(FILE_MD_FONT_SIZE_KEY)
      if (raw != null) return clampFileMdFontSize(Number(raw))
    } catch { void 0 }
    return FILE_MD_FONT_SIZE_DEFAULT
  })
  const setFileMdFontSizeAndPersist = (next: number) => {
    const clamped = clampFileMdFontSize(next)
    setFileMdFontSize(clamped)
    try { localStorage.setItem(FILE_MD_FONT_SIZE_KEY, String(clamped)) } catch { void 0 }
  }
  const [gitPreviewView, setGitPreviewView] = useState<'file' | 'diff'>('file')
  const frameRef = useRef<HTMLIFrameElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const loadedPath = useRef('')
  const dirtyRef = useRef(false)
  const editingRef = useRef(false)
  const mode = relativePath ? resolveFilePreviewMode(relativePath) : null
  const officeMode = mode === 'pdf' || mode === 'docx' ? mode : null
  const absPath = relativePath ? joinWorkspacePath(workspaceRoot, relativePath) : ''
  const maxBytes = mode === 'html' || sourceLocation || fullReadPath === absPath ? WORKSPACE_TEXT_MAX_BYTES : PREVIEW_READ_MAX_BYTES
  const htmlDocument = useMemo(() => content == null ? '' :
    `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${htmlPolicy}"><script>${escapeScript}</script>${content}`, [content])
  const dirty = editing && normalizeEol(draft) !== normalizeEol(content ?? '')
  dirtyRef.current = dirty
  editingRef.current = editing
  const editable = !!relativePath && content !== null && !truncated && (mode === 'code' || mode === 'markdown' || mode === 'html' || mode === 'text')

  useEffect(() => {
    setGitPreviewView(gitDiff ? 'diff' : 'file')
  }, [relativePath, gitDiff?.patch])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (frameRef.current && event.source === frameRef.current.contentWindow && event.data === 'pi-desktop:exit-file-preview') {
        onExitExpandedPreview?.()
      }
      if (frameRef.current && event.source === frameRef.current.contentWindow && event.data === 'pi-desktop:find-file-preview') setFinding(true)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [onExitExpandedPreview])

  useEffect(() => {
    if (editing || officeMode) return
    const onKey = (event: KeyboardEvent) => {
      if (useUIStore.getState().activePanel !== 'files' || !(event.ctrlKey || event.metaKey)) return
      if (event.target instanceof HTMLElement && event.target.closest('input, textarea, [contenteditable="true"]') && !previewRef.current?.contains(event.target)) return
      if (event.key.toLowerCase() === 'a') {
        const root = previewRef.current
        const selection = window.getSelection()
        const target = root?.querySelector('.files-preview-scroll-host')
        if (!root || !target || !selection || (!root.contains(event.target as Node) && !root.contains(selection.anchorNode))) return
        const range = document.createRange()
        range.selectNodeContents(target)
        selection.removeAllRanges()
        selection.addRange(range)
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (event.key.toLowerCase() !== 'f') return
      event.preventDefault()
      event.stopPropagation()
      setFinding(true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [editing, officeMode])

  useEffect(() => {
    let cancelled = false
    const pathChanged = loadedPath.current !== absPath
    if (!pathChanged && dirtyRef.current) return
    loadedPath.current = absPath
    setContent(null)
    if (pathChanged) setEditing(false)
    setLoadError(null)
    setTruncated(false)
    setImageUrl(null)
    if (!relativePath || !mode || officeMode || mode === 'binary' || mode === 'sheet') {
      setLoading(false)
      return
    }
    setLoading(true)
    const load = async () => {
      try {
        if (mode === 'image') {
          const result = await ipcClient.invoke('shell.readImagePreview', { workspaceRoot, path: relativePath })
          if (cancelled) return
          if (result?.ok && result.dataUrl) setImageUrl(result.dataUrl)
          else setLoadError(result?.error || 'preview_failed')
        } else {
          const result = await readText(relativePath, { maxBytes })
          if (cancelled) return
          if (!result.ok) setLoadError(result.error || 'read_failed')
          else {
            const text = result.content ?? ''
            const isTruncated = result.truncated ?? (result.size != null && result.size > maxBytes)
            const cached = relativePath ? getFileDraft(workspaceRoot, relativePath) : undefined
            setContent(cached?.original ?? text)
            setTruncated(isTruncated)
            if (cached && !isTruncated) {
              setDraft(cached.value)
              setEditing(true)
            } else if (!pathChanged && editingRef.current) setDraft(text)
            else if (pathChanged && mode !== 'markdown' && !isTruncated && !sourceLocation) {
              setDraft(text)
              setEditing(true)
            }
          }
        }
      } catch {
        if (!cancelled) setLoadError('read_failed')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [absPath, workspaceRoot, relativePath, mode, officeMode, readText, maxBytes, refreshKey, localRefresh])

  const conflict = saveConflict?.path === absPath ? saveConflict : null
  const save = async (reviewedRevision?: string) => {
    if (!relativePath || saving || !dirty) return
    setSaving(true)
    try {
      const readCurrent = () => readText(relativePath, { maxBytes: WORKSPACE_TEXT_MAX_BYTES })
      const current = await readCurrent()
      if (!current.ok || current.truncated || !current.revision || current.content === undefined) throw new Error('read_failed')
      if (reviewedRevision ? current.revision !== reviewedRevision : current.content !== content) {
        setSaveConflict({ path: absPath, revision: current.revision, content: current.content })
        return
      }
      const next = withEolOf(current.content, draft)
      const result = await ipcClient.invoke('workspace.fs.writeText', {
        workspaceRoot, path: relativePath, content: next, expectedRevision: current.revision,
      })
      if (result?.error === 'conflict') {
        const latest = await readCurrent()
        if (latest.ok && latest.revision && latest.content !== undefined) {
          if (loadedPath.current === absPath) setSaveConflict({ path: absPath, revision: latest.revision, content: latest.content })
          return
        }
      }
      if (!result?.ok) throw new Error(result?.error || 'write_failed')
      if (loadedPath.current === absPath) {
        setSaveConflict(null)
        setContent(next)
      }
      clearFileDraft(workspaceRoot, relativePath)
      if (relativePath.replace(/\\/g, '/').toLowerCase() === '.vscode/tasks.json') window.dispatchEvent(new CustomEvent('pi-desktop:workspace-tasks-changed', { detail: workspaceRoot }))
      toast.success(t('preview.saved'))
    } catch {
      toast.error(t('preview.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const openExternal = () => void ipcClient.invoke('shell.openPath', { path: absPath }).then((result) => {
    if (!result?.ok) toast.error(t('common:sidebar.revealFailed'))
  }).catch(() => toast.error(t('common:sidebar.revealFailed')))
  const contentRef = useRef<string | null>(null)
  contentRef.current = content
  const attachToChat = () => {
    if (!relativePath) return
    const name = relativePath.split('/').pop() || relativePath
    window.dispatchEvent(
      new CustomEvent('pi-desktop:composer-attach-files', {
        detail: { files: [{ path: absPath, name, kind: getAttachmentKind(name) }] },
      }),
    )
    toast.message(t('toast.attached'))
  }
  // VS Code 式实时更新：AI 在后台改了磁盘文件，正在查看时自动跟进（有未保存草稿时不覆盖）。
  useEffect(() => {
    if (!relativePath || !mode || officeMode || mode === 'binary' || mode === 'sheet' || mode === 'image') return
    if (gitDiff) return
    let cancelled = false
    const poll = async () => {
      if (cancelled || document.hidden) return
      if (dirtyRef.current) return
      try {
        const result = await readText(relativePath, { maxBytes })
        if (cancelled || !result.ok || result.truncated) return
        const next = result.content ?? ''
        if (next !== contentRef.current) {
          if (loadedPath.current === absPath) {
            setContent(next)
            if (editingRef.current) setDraft(next)
          }
        }
      } catch { void 0 }
    }
    const onFocus = () => void poll()
    window.addEventListener('focus', onFocus)
    // 空闲时不做周期性整文件重读；仅在 AI 运行中以 4s 节拍同步变更，失焦切回时会主动刷新一次。
    const timer = window.setInterval(() => {
      if (useUIStore.getState().runState.status !== 'running') return
      void poll()
    }, 4000)
    return () => { cancelled = true; window.removeEventListener('focus', onFocus); window.clearInterval(timer) }
  }, [absPath, workspaceRoot, relativePath, mode, officeMode, maxBytes, gitDiff, readText])
  const wrap = (node: ReactNode) => (
    <div ref={previewRef} className={cn('flex min-h-0 min-w-0 flex-col', fill && 'flex-1')}>
      {gitDiff ? (
        <div className="flex shrink-0 items-center gap-1 border-b border-border/40 px-2 py-1.5" role="group" aria-label={t('preview.gitDiff.view')}>
          <button type="button" aria-pressed={gitPreviewView === 'file'} className={cn('rounded-md px-2 py-1 text-[11px] text-foreground-secondary hover:bg-muted', gitPreviewView === 'file' && 'bg-muted font-medium text-foreground')} onClick={() => setGitPreviewView('file')}>{t('preview.gitDiff.file')}</button>
          <button type="button" aria-pressed={gitPreviewView === 'diff'} className={cn('rounded-md px-2 py-1 text-[11px] text-foreground-secondary hover:bg-muted', gitPreviewView === 'diff' && 'bg-muted font-medium text-foreground')} onClick={() => setGitPreviewView('diff')}>{t('preview.gitDiff.diff')}</button>
          <span className="ml-auto rounded-full bg-muted px-2 py-0.5 text-[10px] text-foreground-secondary">{t(gitDiff.staged ? 'preview.gitDiff.staged' : 'preview.gitDiff.unstaged')}</span>
        </div>
      ) : null}
      {finding && !editing && !officeMode ? <FilePreviewFind container={previewRef} frame={frameRef} revision={`${loading}:${content ?? ''}`} onClose={() => setFinding(false)} /> : null}
      {truncated && !loading && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/40 px-3 py-2 text-[11px] text-foreground-secondary">
          <span>{t(maxBytes < WORKSPACE_TEXT_MAX_BYTES ? 'preview.truncated' : 'preview.previewLimit')}</span>
          {maxBytes < WORKSPACE_TEXT_MAX_BYTES && (
            <button type="button" className="font-medium text-text-action hover:underline" onClick={() => setFullReadPath(absPath)}>{t('preview.tryExpandRead')}</button>
          )}
          <button type="button" className="font-medium text-text-action hover:underline" onClick={openExternal}>{t('preview.openInSystem')}</button>
        </div>
      )}
      {node}
    </div>
  )
  const editorBar = editable || editing ? (
    <div className="flex shrink-0 items-center gap-2 border-b border-border/40 px-3 py-1.5 text-[11px]">
      <div className="flex gap-1">
        <button type="button" aria-pressed={editing} className={cn('rounded px-2 py-1 text-foreground', editing ? 'bg-muted font-semibold' : 'hover:bg-muted')} onClick={() => { if (!editing) { setDraft(content ?? ''); setEditing(true) } }}>{t('preview.edit')}</button>
        <button type="button" aria-pressed={!editing} className={cn('rounded px-2 py-1 text-foreground', !editing ? 'bg-muted font-semibold' : 'hover:bg-muted')} onClick={() => { if (editing && (!dirty || window.confirm(t('preview.discardEdits')))) { if (relativePath) clearFileDraft(workspaceRoot, relativePath); setEditing(false); if (dirty) setLocalRefresh((current) => current + 1) } }}>{t('preview.ready')}</button>
      </div>
      {dirty ? <span className="text-amber-600">{t('preview.unsaved')}</span> : null}
      {!editing ? (
        <div className="flex shrink-0 items-center gap-1 text-foreground-secondary" role="group" aria-label="markdown-preview-font-size">
          <button type="button" title="调小" aria-label="调小" disabled={fileMdFontSize <= FILE_MD_FONT_SIZE_MIN} className="rounded px-1.5 py-1 hover:bg-muted disabled:opacity-40" onClick={() => setFileMdFontSizeAndPersist(fileMdFontSize - 1)}>A-</button>
          <button type="button" title="重置" aria-label="重置" className="rounded px-1.5 py-1 hover:bg-muted" onClick={() => setFileMdFontSizeAndPersist(FILE_MD_FONT_SIZE_DEFAULT)}>{Math.round((fileMdFontSize / FILE_MD_FONT_SIZE_DEFAULT) * 100)}%</button>
          <button type="button" title="调大" aria-label="调大" disabled={fileMdFontSize >= FILE_MD_FONT_SIZE_MAX} className="rounded px-1.5 py-1 hover:bg-muted disabled:opacity-40" onClick={() => setFileMdFontSizeAndPersist(fileMdFontSize + 1)}>A+</button>
        </div>
      ) : null}
      <button type="button" className="ml-auto shrink-0 rounded px-2 py-1 font-medium text-text-action hover:underline" title={t('preview.attachToChat')} onClick={attachToChat}>{t('preview.attachToChat')}</button>
      {editing ? <label className="flex shrink-0 items-center gap-1 text-foreground-secondary"><input type="checkbox" checked={wordWrap} onChange={(event) => { const enabled = event.target.checked; setWordWrap(enabled); try { localStorage.setItem('pi-desktop:file-word-wrap', String(enabled)) } catch { void 0 } }} />{t('preview.wordWrap')}</label> : null}
      {editing ? <button type="button" className="font-medium text-text-action hover:underline disabled:opacity-50" disabled={!dirty || saving} onClick={() => void save()}>{saving ? t('preview.saving') : t('preview.save')}</button> : null}
    </div>
  ) : relativePath ? (
    <div className="flex shrink-0 items-center gap-2 border-b border-border/40 px-3 py-1.5 text-[11px]">
      <button type="button" className="ml-auto shrink-0 rounded px-2 py-1 font-medium text-text-action hover:underline" title={t('preview.attachToChat')} onClick={attachToChat}>{t('preview.attachToChat')}</button>
    </div>
  ) : null

  if (!relativePath) return wrap(<p className="px-3 py-8 text-center text-[12px] text-foreground-secondary/80">{t('preview.pickFile')}</p>)
  if (gitDiff && gitPreviewView === 'diff') return wrap(<GitDiffPreview patch={gitDiff.patch} emptyLabel={t('preview.gitDiff.empty')} />)
  if (officeMode) return wrap(<FileOfficePreview key={JSON.stringify([workspaceRoot, relativePath, refreshKey])} workspaceRoot={workspaceRoot} relativePath={relativePath} mode={officeMode} onOpenExternal={openExternal} />)
  if (loading) return wrap(<p className="px-3 py-6 text-[12px] text-foreground-secondary/80">{t('preview.loading')}</p>)
  if (loadError) {
    const key = loadError === 'too_large' ? 'tooLarge' : loadError === 'binary' ? 'binary' : loadError === 'not_found' ? 'deleted' : 'error'
    return wrap(<div className="space-y-2 px-3 py-6 text-[12px] text-foreground-secondary"><p>{t(`preview.${key}`)}</p><button type="button" className="font-medium text-text-action hover:underline" onClick={openExternal}>{t('preview.openInSystem')}</button></div>)
  }
  if (mode === 'image') return wrap(imageUrl ? <FileImagePreview src={imageUrl} name={relativePath} /> : null)
  if (mode === 'binary' || mode === 'sheet') return wrap(<div className="space-y-2 px-3 py-6 text-[12px] text-foreground-secondary"><p>{t('preview.binary')}</p><button type="button" className="font-medium text-text-action hover:underline" onClick={openExternal}>{t('preview.openInSystem')}</button></div>)
  if (content == null) return wrap(null)
  const conflictPreview = conflict && (
    <div role="alert" className="shrink-0 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
      <p>{t('preview.reviewExternalChange')}</p>
      <details open className="my-2">
        <summary className="cursor-pointer">{t('preview.diskVersion')}</summary>
        <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-background p-2">{conflict.content}</pre>
      </details>
      <button type="button" disabled={saving} className="rounded border px-2 py-1" onClick={() => void save(conflict.revision)}>
        {t('preview.overwriteDiskVersion')}
      </button>
      <button type="button" className="ml-2 px-2 py-1" onClick={() => setSaveConflict(null)}>
        {t('preview.keepDraft')}
      </button>
    </div>
  )
  if (editing) return wrap(<>{editorBar}{conflictPreview}<FileTextEditor path={relativePath} value={draft} saving={saving} wordWrap={wordWrap} onChange={(value) => { setDraft(value); putFileDraft(workspaceRoot, relativePath, content, value) }} onSave={() => void save()} /></>)
  if (sourceLocation) return wrap(<FileSourcePreview code={content} lang={guessLangFromPath(relativePath)} path={relativePath} fill={fill} sourceLocation={sourceLocation} />)
  if (mode === 'html' && !truncated) return wrap(<><div>{editorBar}</div><iframe ref={frameRef} title="html-preview" sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={htmlDocument} className="min-h-0 w-full flex-1 border-0 bg-[var(--bg-base)]" /></>)
  if (mode === 'markdown' && !truncated && content.length <= PREVIEW_MD_MAX_CHARS && content.split('\n').length <= PREVIEW_MD_MAX_LINES) return wrap(<><div>{editorBar}</div><FilePreviewScroll scrollClassName="px-4 py-3"><div className="file-md-preview" style={{ '--file-md-font-size': `${fileMdFontSize}px` } as CSSProperties}><MarkdownView baseDirectory={joinWorkspacePath(workspaceRoot, relativePath.split('/').slice(0, -1).join('/'))}>{preserveBlankLinesForPreview(content)}</MarkdownView></div></FilePreviewScroll></>)
  if (mode === 'markdown' && !truncated) return wrap(<>{editorBar}<div role="status" className="shrink-0 border-b border-border/40 px-3 py-2 text-[11px] text-foreground-secondary">{t('preview.markdownPlainText')}</div><PlainTextFill content={content} /></>)
  if (mode === 'code') return wrap(<><div>{editorBar}</div><FileSourcePreview code={content} lang={guessLangFromPath(relativePath)} path={relativePath} fill={fill} /></>)
  return wrap(<><div>{editorBar}</div><PlainTextFill content={content} /></>)
}

function GitDiffPreview({ patch, emptyLabel }: { patch: string; emptyLabel: string }) {
  if (!patch.trim()) return <p className="px-4 py-5 text-[12px] text-foreground-tertiary">{emptyLabel}</p>
  return (
    <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
      <pre className="m-0 whitespace-pre-wrap break-words rounded-lg border border-border/50 bg-[var(--bg-1)] p-3 font-mono text-[11px] leading-5">
        {patch.split('\n').map((line, index) => (
          <span key={index} className={cn('block', line.startsWith('@@') ? 'text-sky-600' : line.startsWith('+') && !line.startsWith('+++') ? 'text-[var(--diff-added)]' : line.startsWith('-') && !line.startsWith('---') ? 'text-destructive' : 'text-foreground-secondary')}>{line || ' '}</span>
        ))}
      </pre>
    </div>
  )
}
