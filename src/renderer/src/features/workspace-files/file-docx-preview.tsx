import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import DOMPurify from 'dompurify'
import DocxWorker from './file-docx.worker?worker'

const policy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
const style = 'body{margin:16px;font:15px/1.6 system-ui,sans-serif;color:#222;background:#fff;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{border-collapse:collapse;max-width:100%}td,th{border:1px solid #ccc;padding:.35em .6em}pre{white-space:pre-wrap}'

export default function FileDocxPreview({ bytes }: { bytes: Uint8Array }) {
  const { t } = useTranslation('files')
  const [html, setHtml] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let worker: Worker | undefined
    let timer = 0
    const stop = () => { window.clearTimeout(timer); worker?.terminate() }
    const fail = () => { stop(); setFailed(true) }
    try {
      worker = new DocxWorker()
      worker.onerror = fail
      worker.onmessageerror = fail
      worker.onmessage = (event: MessageEvent<string | null>) => {
        if (typeof event.data !== 'string') return fail()
        stop()
        setHtml(DOMPurify.sanitize(event.data, {
          ALLOWED_TAGS: ['p', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i', 'u', 's', 'sub', 'sup', 'blockquote', 'pre', 'code', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'img', 'hr', 'span', 'div'],
          ALLOWED_ATTR: ['src', 'alt', 'colspan', 'rowspan'],
        }))
      }
      timer = window.setTimeout(fail, 15_000)
      const source = bytes.slice().buffer
      worker.postMessage(source, [source])
    } catch { fail() }
    return stop
  }, [bytes])

  if (failed) return <p role="alert" className="p-3 text-xs text-foreground-secondary">{t('preview.office.error')}</p>
  if (html === null) return <p role="status" className="p-3 text-xs text-foreground-secondary">{t('preview.loading')}</p>
  if (!html.trim()) return <p role="status" className="p-3 text-xs text-foreground-secondary">{t('preview.office.empty')}</p>
  return <iframe
    className="min-h-0 w-full flex-1 border-0 bg-white"
    referrerPolicy="no-referrer"
    sandbox=""
    title={t('preview.office.word')}
    srcDoc={`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>${style}</style>${html}`}
  />
}
