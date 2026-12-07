import { lazy, Suspense, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ipcClient } from '@renderer/lib/ipc-client'

function OfficePreviewError() {
  const { t } = useTranslation('files')
  return <p role="alert" className="p-3 text-xs text-foreground-secondary">{t('preview.office.error')}</p>
}

const PdfPreview = lazy(() => import('./file-pdf-preview').catch(() => ({ default: OfficePreviewError })))
const DocxPreview = lazy(() => import('./file-docx-preview').catch(() => ({ default: OfficePreviewError })))

type OfficePreviewResult = { bytes: Uint8Array } | { error: string }

export function FileOfficePreview({ workspaceRoot, relativePath, mode, onOpenExternal }: {
  workspaceRoot: string
  relativePath: string
  mode: 'pdf' | 'docx'
  onOpenExternal: () => void
}) {
  const { t } = useTranslation('files')
  const [result, setResult] = useState<OfficePreviewResult | null>(null)
  useEffect(() => {
    let disposed = false
    void ipcClient.invoke('shell.readBinaryPreview', { workspaceRoot, path: relativePath }).then((res) => {
      if (disposed) return
      setResult(res?.ok && res.bytes instanceof Uint8Array
        ? { bytes: res.bytes }
        : { error: res?.error || 'read_failed' })
    }).catch(() => { if (!disposed) setResult({ error: 'read_failed' }) })
    return () => { disposed = true }
  }, [workspaceRoot, relativePath])

  const loading = <p role="status" className="p-3 text-xs text-foreground-secondary">{t('preview.loading')}</p>
  const Preview = mode === 'pdf' ? PdfPreview : DocxPreview
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/40 px-3 py-1.5 text-xs">
        <span className="text-foreground-secondary">{t(mode === 'pdf' ? 'preview.office.pdf' : 'preview.office.word')}</span>
        <button type="button" className="font-medium text-text-action hover:underline" onClick={onOpenExternal}>{t('preview.openInSystem')}</button>
      </div>
      {!result ? loading : 'error' in result ? (
        <p role="alert" className="p-3 text-xs text-foreground-secondary">{t(result.error === 'too_large' ? 'preview.office.tooLarge' : result.error === 'not_found' ? 'preview.deleted' : result.error === 'remote_unsupported' ? 'preview.office.remote' : 'preview.office.error')}</p>
      ) : <Suspense fallback={loading}><Preview bytes={result.bytes} /></Suspense>}
    </>
  )
}
