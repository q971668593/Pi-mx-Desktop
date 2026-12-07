import { describe, expect, it } from 'vitest'
import {
  classifyRecoveryError,
  decideRecovery,
  pruneBudget,
  recordAttempt,
  resetBudget,
  type RecoveryBudgetState,
} from './recovery-policy'

const NOW = 1_700_000_000_000
const opts = { now: () => NOW }

function budgetWith(attemptsAgoMs: number[], errorClass: 'crash' | 'unknown' = 'crash'): RecoveryBudgetState {
  return { attempts: attemptsAgoMs.map((ago) => ({ at: NOW - ago, errorClass })) }
}

describe('decideRecovery user-initiated guard', () => {
  it('never treats user-initiated stop as a crash', () => {
    const d = decideRecovery(
      { userInitiated: true, hasUnfinishedTurn: true, errorClass: 'crash', budget: { attempts: [] } },
      opts,
    )
    expect(d.action).toBe('none')
  })

  it('user-initiated wins even over deterministic classes', () => {
    const d = decideRecovery(
      { userInitiated: true, hasUnfinishedTurn: true, errorClass: 'auth', budget: { attempts: [] } },
      opts,
    )
    expect(d.action).toBe('none')
  })
})

describe('decideRecovery deterministic failure short-circuit', () => {
  for (const cls of ['auth', 'model-removed', 'payload'] as const) {
    it(`gives up immediately on ${cls} regardless of budget`, () => {
      const d = decideRecovery(
        { userInitiated: false, hasUnfinishedTurn: true, errorClass: cls, budget: { attempts: [] } },
        opts,
      )
      expect(d.action).toBe('give-up')
      if (d.action === 'give-up') {
        expect(d.reason).toBe(`deterministic-${cls}`)
        expect(d.diagnosis.length).toBeGreaterThan(10)
      }
    })
  }

  it('auth diagnosis points at re-login, not retry', () => {
    const d = decideRecovery(
      { userInitiated: false, hasUnfinishedTurn: true, errorClass: 'auth', budget: { attempts: [] } },
      opts,
    )
    if (d.action === 'give-up') expect(d.diagnosis).toContain('授权')
  })
})

describe('decideRecovery budget and backoff', () => {
  it('first recovery is immediate (user is staring at the screen)', () => {
    const d = decideRecovery(
      { userInitiated: false, hasUnfinishedTurn: true, errorClass: 'crash', budget: { attempts: [] } },
      opts,
    )
    expect(d.action).toBe('respawn-and-resume')
    if (d.action === 'respawn-and-resume') expect(d.delayMs).toBe(0)
  })

  it('second recovery backs off 15s, third 60s', () => {
    const b1 = budgetWith([10_000])
    const d1 = decideRecovery(
      { userInitiated: false, hasUnfinishedTurn: true, errorClass: 'crash', budget: b1 },
      opts,
    )
    if (d1.action === 'respawn-and-resume') expect(d1.delayMs).toBe(15_000)

    const b2 = budgetWith([20_000, 10_000])
    const d2 = decideRecovery(
      { userInitiated: false, hasUnfinishedTurn: true, errorClass: 'crash', budget: b2 },
      opts,
    )
    if (d2.action === 'respawn-and-resume') expect(d2.delayMs).toBe(60_000)
  })

  it('exhausts budget after 3 attempts within the window', () => {
    const b = budgetWith([30_000, 20_000, 10_000])
    const d = decideRecovery(
      { userInitiated: false, hasUnfinishedTurn: true, errorClass: 'crash', budget: b },
      opts,
    )
    expect(d.action).toBe('give-up')
    if (d.action === 'give-up') expect(d.reason).toBe('budget-exhausted')
  })

  it('sliding window: attempts older than 1h do not count', () => {
    const b = budgetWith([3_700_000, 3_650_000, 3_600_500]) // 全部超过 1 小时
    const d = decideRecovery(
      { userInitiated: false, hasUnfinishedTurn: true, errorClass: 'crash', budget: b },
      opts,
    )
    expect(d.action).toBe('respawn-and-resume')
  })

  it('idle session without unfinished turn respawns without resuming', () => {
    const d = decideRecovery(
      { userInitiated: false, hasUnfinishedTurn: false, errorClass: 'crash', budget: { attempts: [] } },
      opts,
    )
    expect(d.action).toBe('respawn-idle')
  })
})

describe('classifyRecoveryError', () => {
  it('detects auth failures', () => {
    expect(classifyRecoveryError('HTTP 401 unauthorized')).toBe('auth')
    expect(classifyRecoveryError('invalid api key provided')).toBe('auth')
    expect(classifyRecoveryError('403 Forbidden')).toBe('auth')
  })

  it('detects model removal', () => {
    expect(classifyRecoveryError('model not found: gpt-x')).toBe('model-removed')
    expect(classifyRecoveryError('The model does not exist')).toBe('model-removed')
  })

  it('detects payload rejection incl. dangling tool calls', () => {
    expect(classifyRecoveryError('400 invalid request')).toBe('payload')
    expect(classifyRecoveryError('tool_use ids must have tool_result')).toBe('payload')
  })

  it('detects resource exhaustion', () => {
    expect(classifyRecoveryError('OOM killed')).toBe('resource')
    expect(classifyRecoveryError('JavaScript heap out of memory')).toBe('resource')
  })

  it('falls back to unknown for empty/unrecognized text', () => {
    expect(classifyRecoveryError(undefined)).toBe('unknown')
    expect(classifyRecoveryError('')).toBe('unknown')
    expect(classifyRecoveryError('something weird happened')).toBe('unknown')
  })
})

describe('budget bookkeeping', () => {
  it('recordAttempt appends and prunes in one step', () => {
    const b = budgetWith([3_700_000]) // 过窗
    const next = recordAttempt(b, 'crash', opts)
    expect(next.attempts).toHaveLength(1)
    expect(next.attempts[0].at).toBe(NOW)
  })

  it('pruneBudget does not mutate input', () => {
    const b = budgetWith([3_700_000, 1000])
    const pruned = pruneBudget(b, opts)
    expect(b.attempts).toHaveLength(2)
    expect(pruned.attempts).toHaveLength(1)
  })

  it('resetBudget clears everything', () => {
    expect(resetBudget().attempts).toHaveLength(0)
  })
})
