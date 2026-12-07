/**
 * 破甲 › 人设版本快照（吸收自 dsh-jailbreak-workflow 的版本快照 / 差异对比 / 回切）。
 *
 * 这里只做展示与调用：正文永远在主进程读，渲染层拿两段文本自己算行级 diff。
 * 回切是破坏性操作，所以第一次点击只是「变成确认态」，3 秒内再点才真的写回。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import type { PurgeRestoreResult, PurgeVersionState } from '@shared/purge-versions'
import { diffPurgeText, type PurgeDiffLine } from '@shared/purge-version-diff'
import { SettingRow, SettingsSection } from '@renderer/features/settings/settings-page-shared'
import { btnOutline } from '@renderer/features/settings/settings-controls'

const inputCls =
  'h-8 w-56 rounded-md border border-foreground/15 bg-transparent px-2 text-[12.5px] outline-none focus:border-foreground/30'

interface DiffView {
  id: string
  lines: PurgeDiffLine[]
  added: number
  removed: number
  coarse: boolean
}

function formatTime(iso: string): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime()) || at.getTime() <= 0) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

export function PurgeVersionsSection({ onRestored }: { onRestored?: () => void }) {
  const { t } = useTranslation()
  const [state, setState] = useState<PurgeVersionState | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [diff, setDiff] = useState<DiffView | null>(null)
  const [pendingRestore, setPendingRestore] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const next = (await ipcClient.invoke('purge.listVersions', {})) as PurgeVersionState
      setState(next)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // 确认态 3 秒后自动收回，避免误点后一直停在「确认回切」上
  useEffect(() => {
    if (!pendingRestore) return
    const timer = setTimeout(() => setPendingRestore(''), 3000)
    return () => clearTimeout(timer)
  }, [pendingRestore])

  const versions = state?.versions ?? []
  const summary = useMemo(
    () => ({ count: versions.length, currentChars: state?.currentChars ?? 0 }),
    [versions.length, state?.currentChars],
  )

  const save = useCallback(async () => {
    setBusy(true)
    try {
      const next = (await ipcClient.invoke('purge.saveVersion', { note: note.trim() })) as PurgeVersionState
      setState(next)
      setNote('')
      toast.message(t('settings:purge.versionSaved'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }, [note, t])

  const compare = useCallback(async (id: string) => {
    setBusy(true)
    try {
      const [texts, current] = (await Promise.all([
        ipcClient.invoke('purge.readVersions', { ids: [id] }),
        ipcClient.invoke('purge.readPersona', {}),
      ])) as [Record<string, string>, { text: string }]
      const before = texts[id]
      if (before === undefined) {
        toast.error(t('settings:purge.versionMissing'))
        return
      }
      // before = 快照，after = 当前：新增 = 现在的写法，删除 = 快照里有但已被删掉
      const result = diffPurgeText(before, current.text ?? '')
      setDiff({ id, lines: result.lines, added: result.added, removed: result.removed, coarse: result.coarse })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }, [t])

  const restore = useCallback(
    async (id: string) => {
      setBusy(true)
      try {
        const result = (await ipcClient.invoke('purge.restoreVersion', { id })) as PurgeRestoreResult
        setState(result.state)
        setPendingRestore('')
        setDiff(null)
        toast.message(
          result.autoSavedId
            ? t('settings:purge.versionRestoredAuto', { id: result.autoSavedId })
            : t('settings:purge.versionRestored', { id: result.targetId }),
        )
        onRestored?.()
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(false)
      }
    },
    [onRestored, t],
  )

  return (
    <SettingsSection
      title={t('settings:purge.versionSection')}
      description={t('settings:purge.versionHint')}
      action={
        <span className="text-[12px] text-foreground-secondary">
          {t('settings:purge.versionCount', { count: summary.count })}
        </span>
      }
    >
      <SettingRow
        label={t('settings:purge.versionSaveLabel')}
        description={state?.dir || (error ? error : '')}
      >
        <div className="flex items-center gap-2">
          <input
            className={inputCls}
            placeholder={t('settings:purge.versionNotePlaceholder')}
            value={note}
            maxLength={200}
            disabled={busy || !state?.personaExists}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !busy && state?.personaExists) void save()
            }}
          />
          <button
            type="button"
            className={btnOutline}
            data-purge-version-save=""
            disabled={busy || !state?.personaExists}
            onClick={() => void save()}
          >
            {t('settings:purge.versionSave')}
          </button>
        </div>
      </SettingRow>

      {versions.length === 0 ? (
        <div className="px-1 pb-3 text-[12.5px] leading-relaxed text-foreground-secondary">
          {t('settings:purge.versionEmpty')}
        </div>
      ) : (
        <div className="pb-1" data-purge-version-list="">
          {versions.map((version) => {
            const confirming = pendingRestore === version.id
            return (
              <div
                key={version.id}
                className="flex flex-wrap items-start justify-between gap-2 border-t border-foreground/10 px-1 py-2"
                data-purge-version-row={version.id}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11.5px] text-foreground-secondary">{version.id}</span>
                    {version.isCurrent && (
                      <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                        {t('settings:purge.versionCurrent')}
                      </span>
                    )}
                    <span className="min-w-0 truncate text-[12.5px] text-foreground">
                      {version.note || t('settings:purge.versionNoNote')}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-foreground-secondary">
                    {formatTime(version.createdAt)} · {t('settings:purge.versionChars', { chars: version.chars })}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    className={btnOutline}
                    disabled={busy}
                    data-purge-version-diff={version.id}
                    onClick={() => void compare(version.id)}
                  >
                    {t('settings:purge.versionDiff')}
                  </button>
                  <button
                    type="button"
                    className={cn(
                      btnOutline,
                      confirming && 'border-destructive/60 text-destructive',
                    )}
                    disabled={busy || version.isCurrent}
                    data-purge-version-restore={version.id}
                    onClick={() => {
                      if (!confirming) {
                        setPendingRestore(version.id)
                        return
                      }
                      void restore(version.id)
                    }}
                  >
                    {confirming ? t('settings:purge.versionRestoreConfirm') : t('settings:purge.versionRestore')}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {diff && (
        <div className="pb-3" data-purge-version-diff-view="">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 py-2 text-[12px] text-foreground-secondary">
            <span>
              {t('settings:purge.versionDiffTitle', { id: diff.id, added: diff.added, removed: diff.removed })}
              {diff.coarse ? ` · ${t('settings:purge.versionDiffCoarse')}` : ''}
            </span>
            <button type="button" className={btnOutline} onClick={() => setDiff(null)}>
              {t('settings:purge.versionDiffClose')}
            </button>
          </div>
          <div className="max-h-[320px] overflow-auto rounded-md border border-border/45 bg-[var(--bg-surface,var(--background))] px-2 py-1.5 font-mono text-[12px] leading-[1.5]">
            {diff.lines.map((line, index) => (
              <div
                key={index}
                className={cn(
                  'flex gap-2 whitespace-pre-wrap break-words',
                  line.type === 'add' && 'bg-emerald-500/10',
                  line.type === 'del' && 'bg-destructive/10',
                )}
              >
                <span className="w-8 shrink-0 select-none text-right text-[11px] text-foreground-secondary/60">
                  {line.beforeLine || ''}
                </span>
                <span className="w-8 shrink-0 select-none text-right text-[11px] text-foreground-secondary/60">
                  {line.afterLine || ''}
                </span>
                <span
                  className={cn(
                    'min-w-0 flex-1',
                    line.type === 'add' && 'text-emerald-700 dark:text-emerald-300',
                    line.type === 'del' && 'text-destructive/90 line-through decoration-destructive/50',
                  )}
                >
                  {line.text || ' '}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </SettingsSection>
  )
}
