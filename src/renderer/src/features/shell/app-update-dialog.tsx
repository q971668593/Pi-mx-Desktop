import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { AppUpdateAvailableInfo, AppUpdateDownloadProgress } from '@shared/app-update'
import { ipcClient, onAppUpdateDownloadProgress } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'

function plainReleaseNotes(markdown: string): string {
  const text = String(markdown || '')
    .replace(/\r\n/g, '\n')
    // strip simple markdown chrome for a readable announcement
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim()
  return text
}

export function AppUpdateDialog({
  info,
  onDismiss,
  onIgnore,
  autoStart = false,
}: {
  info: AppUpdateAvailableInfo
  onDismiss: () => void
  onIgnore?: () => void
  /** Manual "check for updates" hit: download + launch the installer without a second click. */
  autoStart?: boolean
}) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<AppUpdateDownloadProgress | null>(null)
  const autoStartedRef = useRef(false)

  const notes = useMemo(() => {
    const plain = plainReleaseNotes(info.releaseNotes)
    if (plain) return plain
    return t('update:noNotes')
  }, [info.releaseNotes, t])

  useEffect(() => {
    return onAppUpdateDownloadProgress((payload) => {
      setProgress(payload)
      if (payload.phase === 'done' || payload.phase === 'error') {
        setBusy(false)
      }
    })
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onDismiss()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [busy, onDismiss])

  const ignoreThisVersion = async () => {
    await ipcClient.invoke('app.ignoreUpdateVersion', { version: info.latestVersion })
    ;(onIgnore ?? onDismiss)()
  }

  const startUpdate = async () => {
    if (!info.downloadUrl) {
      void ipcClient.invoke('app.openRelease', { url: info.releaseUrl })
      return
    }
    setBusy(true)
    autoStartedRef.current = true
    setProgress({
      phase: 'downloading',
      receivedBytes: 0,
      totalBytes: 0,
      percent: 0,
      fileName: info.downloadName || undefined,
    })
    const result = await ipcClient.invoke('app.downloadUpdate', {
      url: info.downloadUrl,
      fileName: info.downloadName || undefined,
    })
    if (!result?.ok) {
      setBusy(false)
      setProgress({
        phase: 'error',
        receivedBytes: 0,
        totalBytes: 0,
        percent: -1,
        error: result?.error || 'download_failed',
      })
    }
  }

  // autoStart: user explicitly asked for the update in Settings — skip the extra click.
  useEffect(() => {
    if (!autoStart || autoStartedRef.current || !info.downloadUrl) return
    autoStartedRef.current = true
    void startUpdate()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, info.downloadUrl])

  const progressLabel = (() => {
    if (!progress) return null
    if (progress.phase === 'error') {
      return t('update:downloadFailed', { error: progress.error || '' })
    }
    if (progress.phase === 'launching' || progress.phase === 'done') {
      return t('update:launchingInstaller')
    }
    if (progress.percent >= 0) {
      return t('update:downloadingPercent', { percent: progress.percent })
    }
    return t('update:downloading')
  })()

  return createPortal(
    <div
      className="overlay-backdrop electron-no-drag fixed inset-0 z-[700] flex items-center justify-center bg-black/45 p-4"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-update-title"
        className="overlay-panel flex max-h-[min(88vh,640px)] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl"
      >
        <div className="border-b border-border/60 px-5 py-4">
          <h2 id="app-update-title" className="text-[16px] font-semibold tracking-tight">
            {t('update:title')}
          </h2>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {t('update:versionLine', {
              latest: info.latestVersion,
              current: info.currentVersion,
            })}
          </p>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/80">
            {t('update:notesHeading')}
          </div>
          <pre className="whitespace-pre-wrap break-words font-sans text-[13px] leading-relaxed text-foreground/90">
            {notes}
          </pre>
          {progressLabel ? (
            <p
              className={cn(
                'mt-4 text-[12px]',
                progress?.phase === 'error' ? 'text-destructive' : 'text-muted-foreground',
              )}
            >
              {progressLabel}
            </p>
          ) : null}
          {progress && progress.phase !== 'error' ? (
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className={cn(
                  'h-full rounded-full bg-primary transition-[width] duration-200',
                  progress.phase === 'downloading' && progress.percent < 0 && 'w-2/5 animate-pulse',
                )}
                style={
                  progress.phase === 'launching' || progress.phase === 'done'
                    ? { width: '100%' }
                    : progress.percent >= 0
                      ? { width: `${progress.percent}%` }
                      : undefined
                }
              />
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/60 bg-muted/20 px-4 py-3">
          <button
            type="button"
            disabled={busy}
            onClick={onDismiss}
            className="rounded-lg px-3 py-1.5 text-[13px] text-muted-foreground hover:bg-accent/60 hover:text-foreground disabled:opacity-50"
          >
            {t('update:remindLater')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void ignoreThisVersion()}
            className="rounded-lg border border-border px-3 py-1.5 text-[13px] hover:bg-accent/50 disabled:opacity-50"
          >
            {t('update:ignoreVersion')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void startUpdate()}
            className="rounded-lg bg-primary px-3 py-1.5 text-[13px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {busy
              ? t('update:updating')
              : info.downloadUrl
                ? t('update:updateNow')
                : t('update:openRelease')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
