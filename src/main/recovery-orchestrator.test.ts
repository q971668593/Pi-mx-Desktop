import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  clearRecoveryBudget,
  executeCrashRecoveryPlan,
  extractErrorText,
  planCrashRecovery,
  quickTailUnfinished,
  readRecoveryBudget,
} from './recovery-orchestrator'

let dir: string
let budgetFile: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pi-recovery-test-'))
  budgetFile = join(dir, 'budget.json')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function writeSessionJsonl(entries: Array<Record<string, unknown>>): string {
  const file = join(dir, `sess-${Math.random().toString(36).slice(2)}.jsonl`)
  writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
  return file
}

const userEntry = { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } }
const assistantTextEntry = {
  type: 'message',
  message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
}
const assistantToolCallEntry = {
  type: 'message',
  message: { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'bash' }] },
}
const toolResultEntry = {
  type: 'message',
  message: { role: 'toolResult', toolCallId: 't1', content: [{ type: 'text', text: 'ok' }] },
}

describe('extractErrorText', () => {
  it('prefers signal lines over plain tail', () => {
    const text = extractErrorText(['some log', 'more log', 'Error: 401 unauthorized', 'last line'])
    expect(text).toContain('401')
  })

  it('falls back to last line when no signal', () => {
    expect(extractErrorText(['a', 'b'])).toBe('b')
  })

  it('undefined for empty tail', () => {
    expect(extractErrorText([])).toBeUndefined()
    expect(extractErrorText(undefined)).toBeUndefined()
  })
})

describe('quickTailUnfinished', () => {
  it('user message tail → unfinished', () => {
    const f = writeSessionJsonl([userEntry])
    expect(quickTailUnfinished(f)).toBe(true)
  })

  it('assistant text tail → finished', () => {
    const f = writeSessionJsonl([userEntry, assistantTextEntry])
    expect(quickTailUnfinished(f)).toBe(false)
  })

  it('assistant with toolCall tail → unfinished', () => {
    const f = writeSessionJsonl([userEntry, assistantToolCallEntry])
    expect(quickTailUnfinished(f)).toBe(true)
  })

  it('toolResult tail → unfinished (model never replied)', () => {
    const f = writeSessionJsonl([userEntry, assistantToolCallEntry, toolResultEntry])
    expect(quickTailUnfinished(f)).toBe(true)
  })

  it('complete turn ending in assistant text → finished', () => {
    const f = writeSessionJsonl([userEntry, assistantToolCallEntry, toolResultEntry, assistantTextEntry])
    expect(quickTailUnfinished(f)).toBe(false)
  })

  it('missing file → false', () => {
    expect(quickTailUnfinished(join(dir, 'nope.jsonl'))).toBe(false)
  })

  it('truncated last line (crash mid-write) still reads earlier entries', () => {
    const f = writeSessionJsonl([userEntry])
    // 尾部追加半行坏 json，模拟崩溃写一半
    writeFileSync(f, readFileSync(f, 'utf8') + '{"type":"message","mess')
    expect(quickTailUnfinished(f)).toBe(true)
  })
})

describe('planCrashRecovery', () => {
  it('unfinished turn + random crash → respawn-and-resume immediately', () => {
    const f = writeSessionJsonl([userEntry])
    const plan = planCrashRecovery({ sessionFile: f, cwd: dir, exitCode: 1, stderrTail: ['segfault'] }, budgetFile)
    expect(plan.action.action).toBe('respawn-and-resume')
    if (plan.action.action === 'respawn-and-resume') expect(plan.action.delayMs).toBe(0)
  })

  it('finished turn → respawn-idle', () => {
    const f = writeSessionJsonl([userEntry, assistantTextEntry])
    const plan = planCrashRecovery({ sessionFile: f, cwd: dir, exitCode: 1, stderrTail: ['crash'] }, budgetFile)
    expect(plan.action.action).toBe('respawn-idle')
  })

  it('auth error in stderr short-circuits to give-up even with unfinished turn', () => {
    const f = writeSessionJsonl([userEntry])
    const plan = planCrashRecovery(
      { sessionFile: f, cwd: dir, exitCode: 1, stderrTail: ['Error: 401 unauthorized'] },
      budgetFile,
    )
    expect(plan.action.action).toBe('give-up')
    if (plan.action.action === 'give-up') expect(plan.action.diagnosis).toContain('授权')
  })

  it('budget exhausts after 3 attempts', () => {
    const f = writeSessionJsonl([userEntry])
    for (let i = 0; i < 3; i++) {
      planCrashRecovery({ sessionFile: f, cwd: dir, exitCode: 1 }, budgetFile)
    }
    const plan = planCrashRecovery({ sessionFile: f, cwd: dir, exitCode: 1 }, budgetFile)
    expect(plan.action.action).toBe('give-up')
    if (plan.action.action === 'give-up') expect(plan.action.reason).toBe('budget-exhausted')
  })

  it('budget persists across calls (file-backed)', () => {
    const f = writeSessionJsonl([userEntry])
    planCrashRecovery({ sessionFile: f, cwd: dir, exitCode: 1 }, budgetFile)
    const stored = readRecoveryBudget(budgetFile, f)
    expect(stored.attempts).toHaveLength(1)
    expect(existsSync(budgetFile)).toBe(true)
  })

  it('clearRecoveryBudget resets', () => {
    const f = writeSessionJsonl([userEntry])
    planCrashRecovery({ sessionFile: f, cwd: dir, exitCode: 1 }, budgetFile)
    clearRecoveryBudget(budgetFile, f)
    expect(readRecoveryBudget(budgetFile, f).attempts).toHaveLength(0)
  })
})

describe('executeCrashRecoveryPlan', () => {
  function makeDeps() {
    const notices: Array<{ phase: string; diagnosis?: string }> = []
    const calls: string[] = []
    return {
      notices,
      calls,
      deps: {
        budgetFilePath: budgetFile,
        respawnWorker: async () => {
          calls.push('respawn')
          return true
        },
        triggerRecoverTurn: async () => {
          calls.push('recoverTurn')
          return { resumed: true }
        },
        notify: (n: { phase: string; diagnosis?: string }) => notices.push(n),
      },
    }
  }

  it('give-up notifies diagnosis without respawning', async () => {
    const { notices, calls, deps } = makeDeps()
    await executeCrashRecoveryPlan(
      { sessionFile: 'x', cwd: dir, exitCode: 1 },
      {
        action: { action: 'give-up', reason: 'deterministic-auth', diagnosis: '重新授权' },
        errorClass: 'auth',
        unfinishedTurn: true,
      },
      deps as never,
    )
    expect(calls).toHaveLength(0)
    expect(notices[0].phase).toBe('giveup')
    expect(notices[0].diagnosis).toBe('重新授权')
  })

  it('respawn-and-resume: notify start, respawn, then resume', async () => {
    const { notices, calls, deps } = makeDeps()
    await executeCrashRecoveryPlan(
      { sessionFile: 'x', cwd: dir, exitCode: 1 },
      {
        action: { action: 'respawn-and-resume', delayMs: 0, reason: 'r' },
        errorClass: 'crash',
        unfinishedTurn: true,
      },
      deps as never,
    )
    expect(calls).toEqual(['respawn', 'recoverTurn'])
    expect(notices.map((n) => n.phase)).toEqual(['started', 'respawned', 'resume-triggered'])
  })

  it('respawn failure notifies resume-failed', async () => {
    const { notices, deps } = makeDeps()
    deps.respawnWorker = async () => false
    await executeCrashRecoveryPlan(
      { sessionFile: 'x', cwd: dir, exitCode: 1 },
      {
        action: { action: 'respawn-and-resume', delayMs: 0, reason: 'r' },
        errorClass: 'crash',
        unfinishedTurn: true,
      },
      deps as never,
    )
    expect(notices[notices.length - 1].phase).toBe('resume-failed')
  })

  it('backoff delay is actually awaited', async () => {
    const { deps } = makeDeps()
    const start = Date.now()
    await executeCrashRecoveryPlan(
      { sessionFile: 'x', cwd: dir, exitCode: 1 },
      {
        action: { action: 'respawn-idle', delayMs: 50, reason: 'r' },
        errorClass: 'crash',
        unfinishedTurn: false,
      },
      deps as never,
    )
    expect(Date.now() - start).toBeGreaterThanOrEqual(40)
  })
})
