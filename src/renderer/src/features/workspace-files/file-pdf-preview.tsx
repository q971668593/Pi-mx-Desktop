import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getDocument, PDFWorker, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist'
import PdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker'

// Package CJK character maps, standard fonts and image decoders with the app. No CDN
// or file:// fetch is needed once the lazy PDF preview chunk has loaded.
const resources = import.meta.glob<string>('../../../../../node_modules/pdfjs-dist/{cmaps,standard_fonts,wasm}/*.{bcmap,pfb,ttf,wasm,js}', {
  eager: true, import: 'default', query: '?url&inline',
})
const assets = new Map(Object.entries(resources).map(([path, url]) => [path.split('/').slice(-2).join('/'), url]))

class LocalPdfAssets {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const directory = kind === 'cMapUrl' ? 'cmaps' : kind === 'standardFontDataUrl' ? 'standard_fonts' : 'wasm'
    const url = assets.get(`${directory}/${filename}`)
    if (!url) throw new Error(`Missing PDF asset: ${filename}`)
    const comma = url.indexOf(',')
    if (comma < 0 || !url.startsWith('data:')) throw new Error(`Invalid PDF asset: ${filename}`)
    const encoded = url.slice(comma + 1)
    return url.slice(0, comma).endsWith(';base64')
      ? Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0))
      : new TextEncoder().encode(decodeURIComponent(encoded))
  }
}

export default function FilePdfPreview({ bytes }: { bytes: Uint8Array }) {
  const { t } = useTranslation('files')
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [page, setPage] = useState(1)
  const [zoom, setZoom] = useState(100)
  const [rendering, setRendering] = useState(true)
  const [error, setError] = useState<'error' | 'password' | null>(null)
  const [width, setWidth] = useState(0)
  const scroller = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    let disposed = false
    let port: Worker | undefined
    let worker: PDFWorker | undefined
    let task: ReturnType<typeof getDocument> | undefined
    let timer = 0
    const fail = () => { if (!disposed) setError('error') }
    const stopTimer = () => window.clearTimeout(timer)
    try {
      port = new PdfWorker()
      port.addEventListener('error', fail)
      timer = window.setTimeout(() => { fail(); port?.terminate() }, 30_000)
      worker = PDFWorker.create({ port })
      task = getDocument({
        data: bytes.slice(), worker, enableXfa: false, useWorkerFetch: false,
        BinaryDataFactory: LocalPdfAssets, cMapUrl: 'cmaps/', cMapPacked: true,
        standardFontDataUrl: 'standard_fonts/', wasmUrl: 'wasm/',
        canvasMaxAreaInBytes: 32 * 1024 * 1024,
      })
      void task.promise.then((doc) => {
        if (!disposed) setPdf(doc)
      }).catch((e: unknown) => {
        if (!disposed) setError(e instanceof Error && e.name === 'PasswordException' ? 'password' : 'error')
      }).finally(stopTimer)
    } catch {
      stopTimer()
      fail()
    }
    return () => {
      disposed = true
      stopTimer()
      port?.removeEventListener('error', fail)
      const close = () => { worker?.destroy(); port?.terminate() }
      if (task) void task.destroy().then(close, close)
      else close()
    }
  }, [bytes])

  useEffect(() => {
    const element = scroller.current
    if (!element) return
    const measure = () => setWidth(Math.max(1, element.clientWidth - 24))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const surface = canvas.current
    if (!pdf || !surface || !width) return
    let disposed = false
    let task: RenderTask | undefined
    setRendering(true)
    setError(null)
    void pdf.getPage(page).then(async (docPage) => {
      if (disposed) return
      const base = docPage.getViewport({ scale: 1 })
      const viewport = docPage.getViewport({ scale: Math.min(1.5, width / base.width) * zoom / 100 })
      const density = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(8_000_000 / (viewport.width * viewport.height)), 8192 / Math.max(viewport.width, viewport.height))
      surface.width = Math.max(1, Math.floor(viewport.width * density))
      surface.height = Math.max(1, Math.floor(viewport.height * density))
      surface.style.width = `${viewport.width}px`
      surface.style.height = `${viewport.height}px`
      task = docPage.render({ canvas: surface, viewport, transform: [density, 0, 0, density, 0, 0], background: '#fff' })
      await task.promise
      if (!disposed) setRendering(false)
    }).catch(() => { if (!disposed) setError('error') })
    return () => { disposed = true; task?.cancel() }
  }, [pdf, page, zoom, width])

  const action = 'rounded px-2 py-1 hover:bg-muted disabled:opacity-40'
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {pdf && <div className="flex shrink-0 flex-wrap items-center justify-center gap-1 border-b border-border/40 px-2 py-1 text-xs">
        <button className={action} type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('preview.office.previous')}</button>
        <span aria-live="polite">{t('preview.office.page', { page, total: pdf.numPages })}</span>
        <button className={action} type="button" disabled={page >= pdf.numPages} onClick={() => setPage(page + 1)}>{t('preview.office.next')}</button>
        <button className={action} type="button" aria-label={t('preview.office.zoomOut')} disabled={zoom <= 50} onClick={() => setZoom(zoom - 25)}>−</button>
        <button className={action} type="button" title={t('preview.office.resetZoom')} onClick={() => setZoom(100)}>{zoom}%</button>
        <button className={action} type="button" aria-label={t('preview.office.zoomIn')} disabled={zoom >= 250} onClick={() => setZoom(zoom + 25)}>+</button>
      </div>}
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto bg-muted/30 p-3">
        {error ? <p role="alert" className="text-xs text-foreground-secondary">{t(error === 'password' ? 'preview.office.password' : 'preview.office.error')}</p>
          : rendering && <p role="status" className="text-xs text-foreground-secondary">{t('preview.loading')}</p>}
        <canvas ref={canvas} aria-label={t('preview.office.page', { page, total: pdf?.numPages ?? 0 })} className="mx-auto block max-w-none shadow-sm" hidden={rendering || Boolean(error)} style={{ display: rendering || error ? 'none' : 'block' }} />
      </div>
    </div>
  )
}
