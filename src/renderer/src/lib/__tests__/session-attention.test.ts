import { beforeEach, describe, expect, it } from 'vitest'
import {
  countAttention,
  reduceSessionAttention,
  selectSessionAttention,
} from '../session-attention'

describe('reduceSessionAttention', () => {
  it('maps waiting UI over running to needs-you', () => {
    expect(
      reduceSessionAttention({
        running: true,
        waitingUi: true,
        settledUnseen: true,
        viewing: false,
      }),
    ).toBe('needs-you')
  })

  it('maps running without waiting to working', () => {
    expect(
      reduceSessionAttention({
        running: true,
        waitingUi: false,
        settledUnseen: false,
        viewing: false,
      }),
    ).toBe('working')
  })

  it('maps settled unseen to done', () => {
    expect(
      reduceSessionAttention({
        running: false,
        waitingUi: false,
        settledUnseen: true,
        viewing: false,
      }),
    ).toBe('done')
  })

  it('clears done when the session is the current view', () => {
    expect(
      reduceSessionAttention({
        running: false,
        waitingUi: false,
        settledUnseen: true,
        viewing: true,
      }),
    ).toBe('idle')
  })

  it('live delegates produce waiting even after the main turn ended', () => {
    expect(
      reduceSessionAttention({
        running: false,
        waitingUi: false,
        settledUnseen: true,
        viewing: false,
        delegatesWaiting: 2,
      }),
    ).toBe('waiting')
  })

  it('viewing does not clear waiting — it is an objective live state', () => {
    expect(
      reduceSessionAttention({
        running: false,
        waitingUi: false,
        settledUnseen: false,
        viewing: true,
        delegatesWaiting: 1,
      }),
    ).toBe('waiting')
  })

  it('zero delegates falls through to the classic done/idle ladder', () => {
    expect(
      reduceSessionAttention({
        running: false,
        waitingUi: false,
        settledUnseen: true,
        viewing: false,
        delegatesWaiting: 0,
      }),
    ).toBe('done')
  })

  it('keeps confirm/input/select/image as waiting when waitingUi is set', () => {
    expect(
      reduceSessionAttention({
        running: false,
        waitingUi: true,
        settledUnseen: false,
        viewing: false,
      }),
    ).toBe('needs-you')
  })
})

describe('selectSessionAttention', () => {
  it('matches mixed path separators', () => {
    expect(
      selectSessionAttention('C:\\s\\a.jsonl', { 'C:/s/a.jsonl': 'working' }),
    ).toBe('working')
  })
})

describe('countAttention', () => {
  it('counts working and needs-you separately', () => {
    expect(
      countAttention({
        a: 'working',
        b: 'needs-you',
        c: 'done',
        d: 'idle',
      }),
    ).toEqual({ working: 1, waiting: 0, needsYou: 1, done: 1 })
  })
})

describe('store projection with delegates waiting', () => {
  beforeEach(async () => {
    const { useUIStore } = await import('@renderer/stores/ui-store')
    useUIStore.setState({
      sessionRuntimeRunning: {},
      sessionWaitingUi: {},
      sessionSettledUnseen: {},
      sessionDelegatesWaiting: {},
      sessionAttention: {},
      historySessionFile: null,
    })
  })

  it('marks the session waiting while delegates run, clears when the count vanishes', async () => {
    const { useUIStore } = await import('@renderer/stores/ui-store')
    const file = '/sessions/parent.jsonl'
    useUIStore.getState().setSessionDelegatesWaiting({ [file]: 3 })
    expect(selectSessionAttention(file, useUIStore.getState().sessionAttention)).toBe('waiting')
    useUIStore.getState().setSessionDelegatesWaiting({})
    expect(selectSessionAttention(file, useUIStore.getState().sessionAttention)).toBe('idle')
  })

  it('running still outranks waiting for the same session', async () => {
    const { useUIStore } = await import('@renderer/stores/ui-store')
    const file = '/sessions/parent.jsonl'
    useUIStore.getState().setSessionDelegatesWaiting({ [file]: 1 })
    useUIStore.getState().setSessionRuntimeRunning(file, true)
    expect(selectSessionAttention(file, useUIStore.getState().sessionAttention)).toBe('working')
    useUIStore.getState().setSessionRuntimeRunning(file, false)
    expect(selectSessionAttention(file, useUIStore.getState().sessionAttention)).toBe('waiting')
  })
})
