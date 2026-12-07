import { expect, test } from '@playwright/test'
import { launchAgentApp, listen, startScriptedModel, type Seen } from './helpers/scripted-agent'

test('keeps the selected model and thinking level through rewind and a slow first token', async () => {
  test.setTimeout(120_000)
  const firstTurn = 'TURN_ONE_ON_MODEL_A'
  const slowTurn = 'TURN_TWO_SLOW_MODEL_B'
  const seen: Seen[] = []
  const server = startScriptedModel((_first, _tools, last) => last.includes(slowTurn)
    ? { delayMs: 2200, text: 'REPLY_FROM_MODEL_B_OK' }
    : { text: 'REPLY_FROM_MODEL_A_OK' }, seen)

  try {
    const agent = await launchAgentApp(await listen(server), { reasoningModel: true })
    try {
      const { win } = agent
      const editor = win.locator('[contenteditable="true"]').last()
      const modelChip = win.locator('[data-composer-model-chip]').last()
      const thinkingChip = win.locator('[data-composer-thinking-chip]').last()
      await agent.newSession()
      await agent.send(firstTurn)
      const firstReply = win.getByText('REPLY_FROM_MODEL_A_OK', { exact: true })
      await expect(firstReply).toBeVisible()
      await expect(modelChip).toHaveText('scripted')

      await editor.click()
      await win.keyboard.press('Escape')
      await win.waitForTimeout(120) // The double-Escape gesture discards key repeats.
      await win.keyboard.press('Escape')
      const tree = win.locator('[data-tree-overlay]')
      await tree.getByText(firstTurn, { exact: true }).first().dblclick()
      await expect(tree).toBeHidden()
      await expect(firstReply).toBeHidden()
      await expect(modelChip).toHaveText('scripted')

      await modelChip.click()
      await win.getByRole('textbox', { name: /search model/i }).fill('scripted-reasoner')
      await win.getByRole('button').filter({ has: win.getByText('scripted-reasoner', { exact: true }) }).last().click()
      await expect(modelChip).toHaveText('scripted-reasoner')
      await expect(thinkingChip).toContainText('High')

      await editor.fill(slowTurn)
      await editor.press('Enter')
      const slowRequest = () => seen.find((r) => r.messages.some((m) => m.text.includes(slowTurn)))
      await expect.poll(() => slowRequest()?.model).toBe('scripted-reasoner')
      const reply = win.getByText('REPLY_FROM_MODEL_B_OK', { exact: true })
      await expect(reply).toBeHidden()
      await expect(modelChip).toHaveText('scripted-reasoner')
      await expect(thinkingChip).toContainText('High')
      await expect(reply).toBeVisible()
      await expect(modelChip).toHaveText('scripted-reasoner')

      const runtime = await win.evaluate(async () => {
        const api = (window as unknown as { piDesktop: { invoke: (channel: string, arg: unknown) => Promise<unknown> } }).piDesktop
        return api.invoke('ipc:runtime.getState', {})
      })
      expect(runtime).toMatchObject({ state: { model: 'mock/scripted-reasoner', thinkingLevel: 'high' } })
    } finally {
      await agent.close()
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
