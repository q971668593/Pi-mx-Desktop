/**
 * T6/G3 检查点快照对比（内容寻址快照的渲染端）。
 *
 * 事实链：pi-rewind 检查点（refs/pi-checkpoints/*）→ worktree-tree SHA →
 * ipc:snapshot.diff/readFile/restoreFile（main 侧 snapshot-tree.ts）。
 *
 * 交互流（03-用户任务基线五状态全覆盖）：
 * 入口：会话树头部「快照对比」按钮 → 选两个检查点 → 文件列表 → 单文件 diff → 可选恢复
 * 出口：关闭 / Esc / 点击遮罩；恢复后 toast 反馈
 * 边缘态：无会话、无检查点、两点相同、无差异、文件过大截断、读取失败、恢复失败
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, RotateCcw, X } from '@renderer/components/icons'
import { toast } from 'sonner'
import { cn } from '@renderer/lib/utils'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { buildDiffRows, type DiffRow, type Segment } from '@renderer/features/ui-blocks/components/line-diff'
import './snapshot-compare.css'

type CheckpointRow = {
  id: string
  sessionId: string
  trigger: string
  turnIndex: number
  toolName?: string
  description?: string
  branch: string
  timestamp: number
  worktreeTreeSha: string
}

type DiffEntry = {
  path: string
  status: 'added' | 'deleted' | 'modified'
  sizeBefore?: number
  sizeAfter?: number
}

type LineRow = Exclude<DiffRow, { kind: 'fold' }>
type FoldRow = Extract<DiffRow, { kind: 'fold' }>

// ---------------------------------------------------------------------------
// 行内 diff 渲染（unified / split 两视图；splitPairs 与 ui-blocks diff 同算法，
// 此处自持一份以免依赖懒加载的 ui-blocks runtime chunk）

function InlineText({ text, segments }: { text: string; segments?: Segment[] }): ReactNode {
  if (!segments || segments.every((s) => !s.changed)) return text || ' '
  return segments.map((segment, index) =>
    segment.changed ? (
      <mark key={index} className="snap-diff-word">
        {segment.text}
      </mark>
    ) : (
      <span key={index}>{segment.text}</span>
    ),
  )
}

function splitPairs(rows: LineRow[]): Array<[LineRow | null, LineRow | null]> {
  const out: Array<[LineRow | null, LineRow | null]> = []
  let index = 0
  while (index < rows.length) {
    const row = rows[index]
    if (row.kind === 'context') {
      out.push([row, row])
      index += 1
      continue
    }
    const dels: LineRow[] = []
    const adds: LineRow[] = []
    while (index < rows.length && rows[index].kind !== 'context') {
      if (rows[index].kind === 'del') dels.push(rows[index])
      else adds.push(rows[index])
      index += 1
    }
    for (let pair = 0; pair < Math.max(dels.length, adds.length); pair += 1) {
      out.push([dels[pair] ?? null, adds[pair] ?? null])
    }
  }
  return out
}

function UnifiedLine({ row }: { row: LineRow }) {
  const sign = row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ' '
  return (
    <div className="snap-diff-line" data-kind={row.kind}>
      <span className="snap-diff-no">{row.kind !== 'add' ? row.oldNo : ''}</span>
      <span className="snap-diff-no">{row.kind !== 'del' ? row.newNo : ''}</span>
      <span className="snap-diff-sign">{sign}</span>
      <span className="snap-diff-text">
        <InlineText text={row.text} segments={'segments' in row ? row.segments : undefined} />
      </span>
    </div>
  )
}

function SplitSide({ row, side }: { row: LineRow | null; side: 'old' | 'new' }) {
  if (!row) return <div className="snap-diff-line" data-kind="empty" />
  const number = side === 'old' ? (row.kind !== 'add' ? row.oldNo : '') : row.kind !== 'del' ? row.newNo : ''
  return (
    <div className="snap-diff-line" data-kind={row.kind}>
      <span className="snap-diff-no">{number}</span>
      <span className="snap-diff-text">
        <InlineText text={row.text} segments={'segments' in row ? row.segments : undefined} />
      </span>
    </div>
  )
}

function FileDiffView({
  before,
  after,
  view,
}: {
  before: string
  after: string
  view: 'unified' | 'split'
}) {
  const { t } = useTranslation()
  const model = useMemo(() => buildDiffRows(before, after), [before, after])
  const [expanded, setExpanded] = useState<string[]>([])

  useEffect(() => {
    setExpanded([])
  }, [before, after])

  const lines: Array<LineRow | FoldRow> = []
  for (const row of model.rows) {
    if (row.kind === 'fold' && expanded.includes(row.id)) lines.push(...(row.rows as LineRow[]))
    else lines.push(row)
  }
  const chunks: Array<{ fold: FoldRow } | { lines: LineRow[] }> = []
  for (const line of lines) {
    if (line.kind === 'fold') chunks.push({ fold: line })
    else {
      const last = chunks[chunks.length - 1]
      if (last && 'lines' in last) last.lines.push(line)
      else chunks.push({ lines: [line] })
    }
  }

  return (
    <div className="snap-diff-body" data-view={view}>
      {chunks.map((chunk, index) =>
        'fold' in chunk ? (
          <button
            key={chunk.fold.id}
            type="button"
            className="snap-diff-fold"
            onClick={() => setExpanded((prev) => [...prev, chunk.fold.id])}
          >
            {t('timeline:snapshotExpandLines', { count: chunk.fold.count })}
          </button>
        ) : view === 'split' ? (
          splitPairs(chunk.lines).map(([left, right], pair) => (
            <div key={`${index}-${pair}`} className="snap-diff-split-row">
              <SplitSide row={left} side="old" />
              <SplitSide row={right} side="new" />
            </div>
          ))
        ) : (
          chunk.lines.map((line, at) => <UnifiedLine key={`${index}-${at}`} row={line} />)
        ),
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// 主 overlay

function checkpointLabel(cp: CheckpointRow, t: (key: string, opts?: Record<string, unknown>) => string): string {
  const time = new Date(cp.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const desc = (cp.description || cp.toolName || cp.trigger || '').slice(0, 24)
  return `#${cp.turnIndex} ${time} · ${desc} · ${cp.worktreeTreeSha.slice(0, 7)}`
}

export function SnapshotCompareOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const sessionFile = useUIStore((s) => s.historySessionFile)

  const [checkpoints, setCheckpoints] = useState<CheckpointRow[]>([])
  const [loadingCps, setLoadingCps] = useState(false)
  const [cpError, setCpError] = useState('')
  const [beforeId, setBeforeId] = useState('')
  const [afterId, setAfterId] = useState('')

  const [diffEntries, setDiffEntries] = useState<DiffEntry[] | null>(null)
  const [diffError, setDiffError] = useState('')
  const [loadingDiff, setLoadingDiff] = useState(false)

  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [fileContent, setFileContent] = useState<{ before: string; after: string; truncated: boolean } | null>(null)
  const [fileError, setFileError] = useState('')
  const [loadingFile, setLoadingFile] = useState(false)
  const [view, setView] = useState<'unified' | 'split'>('unified')

  const [restoreConfirm, setRestoreConfirm] = useState(false)
  const [restoring, setRestoring] = useState(false)

  const diffSeqRef = useRef(0)
  const fileSeqRef = useRef(0)

  const sorted = useMemo(
    () => [...checkpoints].sort((a, b) => a.timestamp - b.timestamp || a.turnIndex - b.turnIndex),
    [checkpoints],
  )
  const beforeCp = sorted.find((c) => c.id === beforeId) || null
  const afterCp = sorted.find((c) => c.id === afterId) || null

  // 打开时加载检查点
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoadingCps(true)
    setCpError('')
    setDiffEntries(null)
    setSelectedPath(null)
    setFileContent(null)
    void ipcClient
      .invoke('rewind.checkpoints', { sessionFile: sessionFile || undefined })
      .then((res: { checkpoints?: CheckpointRow[] }) => {
        if (cancelled) return
        const list = (res?.checkpoints || []).filter((c) => c.worktreeTreeSha)
        const ordered = [...list].sort((a, b) => a.timestamp - b.timestamp || a.turnIndex - b.turnIndex)
        setCheckpoints(list)
        setLoadingCps(false)
        // 默认选最后两个（时间序）：最接近「上一轮 vs 现在」的直觉
        if (ordered.length >= 2) {
          setBeforeId(ordered[ordered.length - 2].id)
          setAfterId(ordered[ordered.length - 1].id)
        } else if (ordered.length === 1) {
          setBeforeId(ordered[0].id)
          setAfterId(ordered[0].id)
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setCpError(e instanceof Error ? e.message : String(e))
        setLoadingCps(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, sessionFile])

  // 两个检查点确定后拉 diff
  useEffect(() => {
    if (!open || !beforeCp || !afterCp || beforeCp.id === afterCp.id) {
      setDiffEntries(null)
      return
    }
    const seq = ++diffSeqRef.current
    setLoadingDiff(true)
    setDiffError('')
    setDiffEntries(null)
    setSelectedPath(null)
    setFileContent(null)
    void ipcClient
      .invoke('snapshot.diff', { beforeSha: beforeCp.worktreeTreeSha, afterSha: afterCp.worktreeTreeSha })
      .then((res: { ok: boolean; entries?: DiffEntry[]; error?: string }) => {
        if (diffSeqRef.current !== seq) return
        setLoadingDiff(false)
        if (res?.ok) setDiffEntries(res.entries || [])
        else setDiffError(String(res?.error || 'error'))
      })
      .catch((e: unknown) => {
        if (diffSeqRef.current !== seq) return
        setLoadingDiff(false)
        setDiffError(e instanceof Error ? e.message : String(e))
      })
  }, [open, beforeCp, afterCp])

  // 选中文件后读取两侧内容
  const loadFile = useCallback(
    (entry: DiffEntry) => {
      if (!beforeCp || !afterCp) return
      const seq = ++fileSeqRef.current
      setSelectedPath(entry.path)
      setLoadingFile(true)
      setFileError('')
      setFileContent(null)
      setRestoreConfirm(false)
      const readSide = async (sha: string): Promise<{ content: string; truncated: boolean }> => {
        const res = await ipcClient.invoke('snapshot.readFile', { treeSha: sha, path: entry.path })
        if (!res?.ok) throw new Error(String(res?.error || 'error'))
        return { content: String(res.content || ''), truncated: !!res.truncated }
      }
      void (async () => {
        try {
          // added: before 为空；deleted: after 为空；modified: 双侧都读
          const before =
            entry.status === 'added' ? { content: '', truncated: false } : await readSide(beforeCp.worktreeTreeSha)
          const after =
            entry.status === 'deleted' ? { content: '', truncated: false } : await readSide(afterCp.worktreeTreeSha)
          if (fileSeqRef.current !== seq) return
          setFileContent({ before: before.content, after: after.content, truncated: before.truncated || after.truncated })
          setLoadingFile(false)
        } catch (e) {
          if (fileSeqRef.current !== seq) return
          setFileError(e instanceof Error ? e.message : String(e))
          setLoadingFile(false)
        }
      })()
    },
    [beforeCp, afterCp],
  )

  const canRestore = !!selectedPath && diffEntries?.some((e) => e.path === selectedPath && e.status !== 'added')

  const doRestore = useCallback(() => {
    if (!beforeCp || !selectedPath) return
    setRestoring(true)
    void ipcClient
      .invoke('snapshot.restoreFile', { treeSha: beforeCp.worktreeTreeSha, path: selectedPath })
      .then((res: { ok: boolean; error?: string }) => {
        setRestoring(false)
        setRestoreConfirm(false)
        if (res?.ok) {
          toast.success(t('timeline:snapshotRestored', { path: selectedPath }))
        } else {
          toast.error(t('timeline:snapshotRestoreFailed', { error: String(res?.error || 'error') }))
        }
      })
      .catch((e: unknown) => {
        setRestoring(false)
        setRestoreConfirm(false)
        toast.error(t('timeline:snapshotRestoreFailed', { error: e instanceof Error ? e.message : String(e) }))
      })
  }, [beforeCp, selectedPath, t])

  // Esc 关闭
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const counts = useMemo(() => {
    const c = { added: 0, deleted: 0, modified: 0 }
    for (const e of diffEntries || []) c[e.status] += 1
    return c
  }, [diffEntries])

  if (!open) return null

  return (
    <div
      className="overlay-backdrop fixed inset-0 z-[130] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="snap-compare-panel flex h-[84vh] w-[min(1100px,94vw)] flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl">
        {/* 头部 */}
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2.5">
          <span className="text-[13px] font-semibold">{t('timeline:snapshotCompareTitle')}</span>
          <div className="ml-auto flex items-center gap-1.5">
            <button type="button" className="snap-icon-btn" onClick={onClose} aria-label={t('common:close')}>
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 选择行 */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
          {loadingCps ? (
            <span className="flex items-center gap-2 text-[12px] text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {t('timeline:snapshotLoadingCheckpoints')}
            </span>
          ) : cpError ? (
            <span className="text-[12px] text-amber-700 dark:text-amber-300">
              {t('timeline:snapshotLoadFailed', { error: cpError })}
            </span>
          ) : sorted.length === 0 ? (
            <span className="text-[12px] text-muted-foreground">
              {t('timeline:snapshotNoCheckpoints')} — {t('timeline:snapshotCheckpointsHint')}
            </span>
          ) : (
            <>
              <label className="snap-cp-select-label">{t('timeline:snapshotBefore')}</label>
              <select className="snap-cp-select" value={beforeId} onChange={(e) => setBeforeId(e.target.value)}>
                {sorted.map((cp) => (
                  <option key={cp.id} value={cp.id}>
                    {checkpointLabel(cp, t)}
                  </option>
                ))}
              </select>
              <span className="text-muted-foreground">→</span>
              <label className="snap-cp-select-label">{t('timeline:snapshotAfter')}</label>
              <select className="snap-cp-select" value={afterId} onChange={(e) => setAfterId(e.target.value)}>
                {sorted.map((cp) => (
                  <option key={cp.id} value={cp.id}>
                    {checkpointLabel(cp, t)}
                  </option>
                ))}
              </select>
              {diffEntries && (
                <span className="ml-2 text-[11.5px] text-muted-foreground">
                  {t('timeline:snapshotDiffCount', { count: diffEntries.length })}
                  {' · '}
                  <span className="text-[var(--success-semantic)]">+{counts.added}</span>{' '}
                  <span className="text-[var(--warning-semantic)]">~{counts.modified}</span>{' '}
                  <span className="text-[var(--danger-semantic)]">−{counts.deleted}</span>
                </span>
              )}
            </>
          )}
        </div>

        {/* 主体：左文件列表 + 右 diff */}
        <div className="flex min-h-0 flex-1">
          <div className="snap-file-list scrollbar-overlay w-[280px] shrink-0 overflow-y-auto border-r border-border">
            {loadingDiff ? (
              <div className="flex items-center gap-2 px-3 py-6 text-[12px] text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              </div>
            ) : diffError ? (
              <p className="px-3 py-4 text-[12px] text-amber-700 dark:text-amber-300">
                {t('timeline:snapshotLoadFailed', { error: diffError })}
              </p>
            ) : beforeCp && afterCp && beforeCp.id === afterCp.id ? (
              <p className="px-3 py-4 text-[12px] text-muted-foreground">{t('timeline:snapshotPickSame')}</p>
            ) : diffEntries && diffEntries.length === 0 ? (
              <p className="px-3 py-4 text-[12px] text-muted-foreground">{t('timeline:snapshotDiffEmpty')}</p>
            ) : (
              (diffEntries || []).map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  className={cn('snap-file-item', selectedPath === entry.path && 'is-active')}
                  onClick={() => loadFile(entry)}
                >
                  <span className="snap-file-status" data-status={entry.status}>
                    {entry.status === 'added' ? '+' : entry.status === 'deleted' ? '−' : '~'}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-left font-mono text-[11.5px]" title={entry.path}>
                    {entry.path}
                  </span>
                </button>
              ))
            )}
          </div>

          <div className="flex min-w-0 flex-1 flex-col">
            {selectedPath && (
              <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
                <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{selectedPath}</span>
                {fileContent?.truncated && (
                  <span className="shrink-0 text-[10.5px] text-amber-700 dark:text-amber-300">
                    {t('timeline:snapshotTruncated')}
                  </span>
                )}
                <div className="snap-view-toggle">
                  <button
                    type="button"
                    className={cn(view === 'unified' && 'is-active')}
                    onClick={() => setView('unified')}
                  >
                    {t('timeline:uiBlock.unified')}
                  </button>
                  <button type="button" className={cn(view === 'split' && 'is-active')} onClick={() => setView('split')}>
                    {t('timeline:uiBlock.split')}
                  </button>
                </div>
                {canRestore &&
                  (restoreConfirm ? (
                    <span className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        className="snap-restore-btn is-danger"
                        disabled={restoring}
                        onClick={doRestore}
                      >
                        {restoring ? <Loader2 className="h-3 w-3 animate-spin" /> : t('timeline:snapshotRestoreConfirm')}
                      </button>
                      <button type="button" className="snap-restore-btn" onClick={() => setRestoreConfirm(false)}>
                        ×
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="snap-restore-btn"
                      title={t('timeline:snapshotRestore')}
                      onClick={() => setRestoreConfirm(true)}
                    >
                      <RotateCcw className="h-3 w-3" />
                      {t('timeline:snapshotRestore')}
                    </button>
                  ))}
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-hidden p-2">
              {!selectedPath ? (
                <p className="px-3 py-8 text-center text-[12px] text-muted-foreground">
                  {t('timeline:snapshotSelectFile')}
                </p>
              ) : loadingFile ? (
                <div className="flex items-center justify-center gap-2 py-10 text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span className="text-[12px]">{t('timeline:snapshotLoadingFile')}</span>
                </div>
              ) : fileError ? (
                <p className="px-3 py-6 text-[12px] text-amber-700 dark:text-amber-300">
                  {t('timeline:snapshotLoadFailed', { error: fileError })}
                </p>
              ) : fileContent ? (
                <FileDiffView before={fileContent.before} after={fileContent.after} view={view} />
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
