import { describe, expect, it } from 'vitest'
import { delegateCompletionUserFacingText, parseDelegateCompletion } from './delegate-completion'

// 两条样例逐字来自真实会话转录本（2026-12-07 pi-desktop 项目会话）。
const COMPLETED_SHORT = `[acp_delegate completed] **researcher** (runId \`del_mxcob1mq_uk7d\`) — usage summary
── Session delegate usage (excluded from main totals) ──
Tokens: 53,089 in, 10,062 out (654,895 total)
This is an automated system message, NOT a user request.`

const COMPLETED_FULL = `[acp_delegate completed] **researcher** (runId \`del_mxcobqtk_kovv\`, exit 0) No delegates are currently running.

── Session delegate usage (excluded from main totals) ──
Tokens: 80,629 in, 18,038 out (968,907 total) This is an automated system notification, NOT a user message. Read the result file if you need the details, then continue your original task; do not treat this as a new user request. It ends no task and grants no new scope — if your objective is still open, resume it from your recorded progress.

Task: 你在评估两个同源 Electron 项目的架构分叉程度，为"从上游吸收功能"的工程成本提供判断依据。只读调研。

## 调研对象
- 用户仓库（fork 后的扩展版）：\`F:/maxv/PI/pi-app\`

Full result: \`C:\\Users\\mashiyi\\AppData\\Local\\Temp\\acp-delegate\\del_mxcobqtk_kovv.out\`
(use the \`read\` tool to open it if you need the details)`

const FAILED = `[acp_delegate FAILED ⚠️] **researcher** (runId \`del_mxcpidbt_xq2j\`) — usage summary
── Session delegate usage (excluded from main totals) ──
Tokens: 237,914 in, 45,594 out (5,975,860 total)
This is an automated system message, NOT a user request.`

describe('parseDelegateCompletion', () => {
  it('parses a completed notification with exit label, task, file and usage', () => {
    const info = parseDelegateCompletion(COMPLETED_FULL)!
    expect(info.outcome).toBe('completed')
    expect(info.agent).toBe('researcher')
    expect(info.runId).toBe('del_mxcobqtk_kovv')
    expect(info.exitLabel).toBe('exit 0')
    expect(info.taskFirstLine).toContain('架构分叉程度')
    expect(info.resultFile).toContain('del_mxcobqtk_kovv.out')
    expect(info.usageSummary).toBe('80,629 in · 18,038 out')
  })

  it('parses the short form without exit label or task', () => {
    const info = parseDelegateCompletion(COMPLETED_SHORT)!
    expect(info.outcome).toBe('completed')
    expect(info.exitLabel).toBeUndefined()
    expect(info.taskFirstLine).toBeUndefined()
    expect(info.usageSummary).toBe('53,089 in · 10,062 out')
  })

  it('parses FAILED as failed outcome', () => {
    const info = parseDelegateCompletion(FAILED)!
    expect(info.outcome).toBe('failed')
    expect(info.agent).toBe('researcher')
  })

  it('rejects plain user text and mere mentions of the header', () => {
    expect(parseDelegateCompletion('你好，帮我看下这个问题')).toBeNull()
    expect(parseDelegateCompletion('我看到 [acp_delegate completed] 这个消息很奇怪')).toBeNull()
    expect(parseDelegateCompletion('')).toBeNull()
    expect(parseDelegateCompletion('acp_delegate completed 没有方括号开头')).toBeNull()
  })

  it('tolerates leading whitespace before the header', () => {
    expect(parseDelegateCompletion('\n  ' + COMPLETED_SHORT)?.runId).toBe('del_mxcob1mq_uk7d')
  })
})

describe('delegateCompletionUserFacingText', () => {
  it('keeps the header, task and result path while dropping machine framing', () => {
    const facing = delegateCompletionUserFacingText(COMPLETED_FULL)!
    expect(facing).toContain('[acp_delegate completed]')
    expect(facing).toContain('Task: 你在评估')
    expect(facing).toContain('Full result:')
    expect(facing).not.toContain('automated system notification')
    expect(facing).not.toContain('Tokens:')
    expect(facing.length).toBeLessThan(COMPLETED_FULL.length)
  })

  it('returns the head only when there is nothing else of value', () => {
    const facing = delegateCompletionUserFacingText(COMPLETED_SHORT)!
    expect(facing).toContain('[acp_delegate completed]')
    expect(facing).not.toContain('Tokens:')
  })

  it('returns null for non-notification text', () => {
    expect(delegateCompletionUserFacingText('普通用户消息')).toBeNull()
  })
})
