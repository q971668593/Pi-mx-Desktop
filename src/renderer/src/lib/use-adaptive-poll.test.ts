import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useAdaptivePoll } from './use-adaptive-poll'

describe('useAdaptivePoll', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not fire while disabled', () => {
    const cb = vi.fn()
    renderHook(() => useAdaptivePoll(false, cb, { fastMs: 100 }))
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(cb).not.toHaveBeenCalled()
  })

  it('fires on the fast cadence when quiet', () => {
    const cb = vi.fn()
    renderHook(() => useAdaptivePoll(true, cb, { fastMs: 100, quietMs: 0, escalateMs: 10_000, slowMs: 500 }))
    act(() => {
      vi.advanceTimersByTime(450)
    })
    expect(cb.mock.calls.length).toBeGreaterThanOrEqual(3)
  })

  it('escalates to the slow cadence after continuous quiet', () => {
    const cb = vi.fn()
    renderHook(() => useAdaptivePoll(true, cb, { fastMs: 100, quietMs: 0, escalateMs: 1_000, slowMs: 1_000 }))
    // Burn past the escalation point.
    act(() => {
      vi.advanceTimersByTime(5_000)
    })
    const before = cb.mock.calls.length
    // In slow mode one more second yields exactly one more fire (not ten).
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(cb.mock.calls.length - before).toBe(1)
  })

  it('stops firing while streaming activity is signalled', () => {
    const cb = vi.fn()
    const { result } = renderHook(() => useAdaptivePoll(true, cb, { fastMs: 100, quietMs: 2_000, escalateMs: 60_000, slowMs: 500 }))
    // Continuous activity: fire count stays at zero even far past several fast ticks.
    act(() => {
      for (let i = 0; i < 10; i++) {
        result.current.signalActivity()
        vi.advanceTimersByTime(100)
      }
    })
    expect(cb).not.toHaveBeenCalled()
    // Once activity stops, the quiet window elapses and probing resumes.
    act(() => {
      vi.advanceTimersByTime(2_500)
    })
    expect(cb).toHaveBeenCalled()
  })
})
