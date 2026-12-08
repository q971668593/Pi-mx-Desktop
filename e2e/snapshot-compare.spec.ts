import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { launchAgentApp, listen, startScriptedModel } from './helpers/scripted-agent'

/**
 * T6 内容寻址快照的端到端验收：真实 git 对象库 + 真实 IPC + 真实 UI。
 *
 * pi-rewind 扩展在 e2e 环境不激活，因此检查点 commit 由本测试直接写入
 * refs/pi-checkpoints/* —— 格式与 pi-rewind 完全一致（sessionId/turn/
 * worktree-tree/created/trigger/branch 行），测的是读取+对比+还原整条链路。
 */

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function writeFile(root: string, rel: string, content: string) {
  const abs = path.join(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content)
}

/** 把工作区当前状态写成 tree 对象（write-tree 读 index，所以先 add -A）。 */
function snapshotTree(cwd: string): string {
  git(cwd, ['add', '-A'])
  return git(cwd, ['write-tree'])
}

/** 按 pi-rewind 的消息格式落一个 checkpoint commit 并更新 ref。 */
function seedCheckpoint(
  cwd: string,
  sessionId: string,
  turn: number,
  treeSha: string,
  createdIso: string,
): void {
  const message = [
    'pi-rewind checkpoint',
    `sessionId ${sessionId}`,
    `turn ${turn}`,
    `worktree-tree ${treeSha}`,
    `created ${createdIso}`,
    'trigger turn_end',
    'branch main',
  ].join('\n')
  const commit = git(cwd, ['commit-tree', treeSha, '-m', message])
  git(cwd, ['update-ref', `refs/pi-checkpoints/${sessionId}/${turn}`, commit])
}

test.describe('snapshot compare overlay', () => {
  test.setTimeout(180_000)

  test('diffs two checkpoint trees and restores a deleted file into the worktree', async () => {
    const model = startScriptedModel(() => ({ text: 'SNAPSHOT_E2E_REPLY' }), [])
    const port = await listen(model)
    const agent = await launchAgentApp(port, { keepHome: true })
    const { win } = agent
    try {
      // --- 准备 git 仓库与两棵内容不同的 tree ---
      const project = path.join(agent.home, 'code', 'demo')
      git(project, ['init'])
      git(project, ['config', 'user.email', 'e2e@example.com'])
      git(project, ['config', 'user.name', 'e2e'])

      writeFile(project, 'app.ts', 'export const version = 1\nexport const tag = "alpha"\n')
      writeFile(project, path.join('src', 'gone.ts'), 'export const GONE_FILE_CONTENT = true\n')
      const treeBefore = snapshotTree(project)

      writeFile(project, 'app.ts', 'export const version = 2\nexport const tag = "beta"\n')
      fs.rmSync(path.join(project, 'src', 'gone.ts'))
      writeFile(project, 'fresh.ts', 'export const fresh = true\n')
      const treeAfter = snapshotTree(project)
      git(project, ['commit', '-m', 'base', '--allow-empty']).length // index 已含目标状态，提交一次让仓库正常

      // --- 建会话拿到真实 sessionId，再按 pi-rewind 格式播种检查点 ---
      await agent.newSession()
      await agent.send('hello')
      await expect(win.getByText('SNAPSHOT_E2E_REPLY')).toBeVisible({ timeout: 30_000 })
      const runtime = (await win.evaluate(async () => {
        const api = (window as unknown as { piDesktop: { invoke: (channel: string, arg: unknown) => Promise<unknown> } }).piDesktop
        return api.invoke('ipc:runtime.getState', {})
      })) as { state?: { sessionId?: string } }
      const sessionId = runtime.state?.sessionId
      expect(sessionId).toBeTruthy()

      seedCheckpoint(project, sessionId!, 1, treeBefore, '2026-01-01T00:00:01.000Z')
      seedCheckpoint(project, sessionId!, 2, treeAfter, '2026-01-01T00:00:02.000Z')

      // --- 打开 Tree 侧栏（命令面板 → Open Tree panel）---
      await win.keyboard.press('Control+k')
      await win.getByText('Open Tree panel').click()
      await expect(win.locator('button[title="Compare snapshots"]')).toBeVisible({ timeout: 15_000 })

      // --- 打开快照对比 overlay ---
      await win.locator('button[title="Compare snapshots"]').click()
      await expect(win.getByText('Checkpoint Snapshot Compare')).toBeVisible()

      // 默认选最近两个检查点：3 个文件变化（modified + deleted + added）
      await expect(win.getByText('3 files changed')).toBeVisible({ timeout: 15_000 })

      // 删除的文件：点开后能从基准 tree 读出内容
      await win.getByText('gone.ts').click()
      await expect(win.getByText(/GONE_FILE_CONTENT/)).toBeVisible({ timeout: 10_000 })

      // --- 单文件还原：两步确认后写回工作区 ---
      expect(fs.existsSync(path.join(project, 'src', 'gone.ts'))).toBe(false)
      await win.getByText('Restore to before state').click()
      await win.getByText('Overwrite worktree?').click()
      await expect.poll(() => fs.existsSync(path.join(project, 'src', 'gone.ts')), { timeout: 10_000 }).toBe(true)
      expect(fs.readFileSync(path.join(project, 'src', 'gone.ts'), 'utf8')).toContain('GONE_FILE_CONTENT')

      // 修改的文件两侧都读得出来（内容寻址 diff 的端到端证据）
      await win.getByText('app.ts').click()
      await expect(win.getByText(/version = 1/).first()).toBeVisible({ timeout: 10_000 })
      await expect(win.getByText(/version = 2/).first()).toBeVisible()

      if (process.env.SHOT) await win.screenshot({ path: process.env.SHOT })
    } finally {
      await agent.close()
    }
  })
})
