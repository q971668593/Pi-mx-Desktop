import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { launchAgentApp, listen, startScriptedModel } from './helpers/scripted-agent'

// Minimal DOCX ZIP with a content types manifest and one paragraph in word/document.xml.
const word = 'UEsDBBQAAAAIADCBh12sbhJanQAAANwAAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbF2PMQ7CMAxFr1JlRdSIgQG1XdiBgQtYqdtGxHaUGCi3RwWpA/PXe0+/ub0TlWrmKKV1k1k6AhQ/EWOpNZHMHAfNjFZqzSMk9HccCfa73QG8ipHY1haH65rLk3IOPVVXzHZGptbBS3MPvfoHk1g9c3TV6Yct5dZhSjF4tKACT+n/mlsdhuBp5RdbyuqplCAjx3pdGINsFj10DXxPdR9QSwMEFAAAAAgAMIGHXUyaZCF/AAAAqAAAABEAAAB3b3JkL2RvY3VtZW50LnhtbEXOQQ7DIAwEwK9EeUAc9dADonyhb6DESZAwtgwtye8r0kMvs4fVSmubWTi8CXMdDkq5mPYY91rFAJSwI/kysWA+KK2s5GuZWDdorIsoBywl5o0S3Ob5DuRjHp1t5sXL2VM62qnuua4x4CCKn4htwMOTJLTQu65eyuVvD/9v7gtQSwECFAAUAAAACAAwgYddrG4SWp0AAADcAAAAEwAAAAAAAAAAAAAAgAEAAAAAW0NvbnRlbnRfVHlwZXNdLnhtbFBLAQIUABQAAAAIADCBh11MmmQhfwAAAKgAAAARAAAAAAAAAAAAAACAAc4AAAB3b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAAAgACAIAAAAB8AQAAAAA='

function samplePdf() {
  const stream = '1 0 0 rg 0 0 120 120 re f\n'
  const page = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 120] /Contents 4 0 R >>'
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>', page,
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`, page]
  let out = '%PDF-1.4\n'
  const offsets = objects.map((obj, i) => {
    const offset = out.length
    out += `${i + 1} 0 obj\n${obj}\nendobj\n`
    return `${String(offset).padStart(10, '0')} 00000 n \n`
  })
  return `${out}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${out.length}\n%%EOF\n`
}

test('previews PDF and DOCX directly from the file tree', async () => {
  const model = startScriptedModel(() => ({ text: 'ok' }), [])
  const parent = path.resolve('.文档/AI产物/验证/upstream-port')
  fs.mkdirSync(parent, { recursive: true })
  const home = fs.mkdtempSync(path.join(parent, 'office-e2e-'))
  try {
    const agent = await launchAgentApp(await listen(model), { home, productionRenderer: true, config: { rightPanelCollapsed: false } })
    try {
      fs.writeFileSync(path.join(agent.project, 'example.pdf'), samplePdf())
      fs.writeFileSync(path.join(agent.project, 'example.docx'), Buffer.from(word, 'base64'))
      fs.writeFileSync(path.join(agent.project, 'broken.docx'), 'not a Word file')
      const { win } = agent
      await agent.newSession()
      await win.getByRole('button', { name: 'Expand right panel' }).click()
      await win.getByRole('tab', { name: 'Files' }).click()
      const open = async (name: string) => {
        const tree = win.getByRole('button', { name: 'Expand file tree', exact: true }).and(win.locator('button:enabled'))
        if (await tree.isVisible()) await tree.click()
        await win.getByRole('button', { name, exact: true }).click()
      }
      await open('example.pdf')
      const canvas = win.locator('canvas[aria-label="Page 1 of 2"]')
      await expect(canvas).toBeVisible()
      expect(await canvas.evaluate((node: HTMLCanvasElement) => Array.from(node.getContext('2d')!.getImageData(5, 5, 1, 1).data))).toEqual([255, 0, 0, 255])
      await win.getByRole('button', { name: 'Next page' }).click()
      await expect(win.locator('canvas[aria-label="Page 2 of 2"]')).toBeVisible()
      await win.getByRole('button', { name: 'Zoom in' }).click()
      await expect(win.getByRole('button', { name: '125%' })).toBeVisible()
      await open('example.docx')
      await expect(win.frameLocator('iframe[title="Word document (content preview)"]').getByText('Office preview example')).toBeVisible()
      await open('broken.docx')
      await expect(win.getByText('The preview could not load.', { exact: false })).toBeVisible()
      await expect(win.getByRole('button', { name: 'Open in system' })).toBeVisible()
    } finally {
      await agent.close()
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    model.close()
  }
})
