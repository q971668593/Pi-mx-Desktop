import { create } from 'zustand'
import { projectBrowserSessionKey, sessionHasBrowserTabs } from '@shared/browser-types'
import { CAPABILITY_IDS, DEFAULT_CAPABILITIES, normalizeCapabilities, type CapabilityId } from '@shared/capabilities'
import { browserActions, useBrowserStore } from '@renderer/features/browser/browser-store'
import { ipcClient } from '@renderer/lib/ipc-client'
import { normalizeSessionFileKey } from '@renderer/lib/session-file-key'
import { useUIStore } from '@renderer/stores/ui-store'

/** 把设置页存的 Record<capability, boolean> 转成能力数组；空对象/无效 → null（=没配过）。 */
export function defaultsRecordToCapabilities(raw: Record<string, unknown> | undefined): CapabilityId[] | null {
  if (!raw || Object.keys(raw).length === 0) return null
  const out: CapabilityId[] = []
  for (const id of CAPABILITY_IDS) {
    if (raw[id] === true) out.push(id)
  }
  return out
}

/** 反向：能力数组 → Record（设置页保存用）。 */
export function capabilitiesToDefaultsRecord(caps: readonly CapabilityId[]): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  for (const id of caps) out[id] = true
  return out
}

/** Unsaved composer (new chat / draft): its switches move to the session file once it exists. */
export const DRAFT_CAPABILITY_KEY = '\u0000draft'
const MAX_REMEMBERED = 300

/**
 * A conversation nobody switched anything in starts with browser and web search on. Turning the browser off stores an empty list, which is an explicit
 * "off" (an absent entry means "never touched" = this default), so the choice is remembered.
 */
export { DEFAULT_CAPABILITIES }

interface SessionCapabilitiesState {
  byKey: Record<string, CapabilityId[]>
  /** 全局默认（设置→通用里配的）；null = 尚未加载/用户没配 → 出厂 DEFAULT_CAPABILITIES。 */
  userDefaults: CapabilityId[] | null
  loaded: boolean
}

export const useSessionCapabilitiesStore = create<SessionCapabilitiesState>(() => ({ byKey: {}, userDefaults: null, loaded: false }))

/** 用户全局默认能力：设置了就用，没设置/没加载就用出厂默认（browser + web-search）。 */
export function userDefaultCapabilities(): CapabilityId[] {
  return useSessionCapabilitiesStore.getState().userDefaults ?? [...DEFAULT_CAPABILITIES]
}

/** 设置页改动后同步进 store。 */
export function setUserDefaultCapabilities(caps: CapabilityId[]): void {
  useSessionCapabilitiesStore.setState({ userDefaults: [...caps] })
}

export function capabilityKey(sessionFile: string | null | undefined): string {
  return (sessionFile && (normalizeSessionFileKey(sessionFile) || sessionFile)) || DRAFT_CAPABILITY_KEY
}

/** Capabilities in effect for a key: what the user stored, or the default when never touched. */
export function capabilitiesFor(byKey: Record<string, CapabilityId[]>, key: string): CapabilityId[] {
  const stored = byKey[key]
  return stored ? [...stored] : userDefaultCapabilities()
}

let loading: Promise<void> | null = null
export function loadSessionCapabilities(): Promise<void> {
  if (!loading) {
    loading = Promise.all([
      ipcClient.invoke('settings.get', { key: 'sessionCapabilities' }) as Promise<{ settings?: { sessionCapabilities?: Record<string, unknown> } } | undefined>,
      ipcClient.invoke('settings.get', { key: 'capabilityDefaults' }).catch(() => undefined) as Promise<{ settings?: { capabilityDefaults?: Record<string, unknown> } } | undefined>,
    ])
      .then(([res, defRes]) => {
        const raw = res?.settings?.sessionCapabilities ?? {}
        const byKey: Record<string, CapabilityId[]> = {}
        for (const [k, v] of Object.entries(raw)) {
          // An empty list is a remembered "off", so keep it.
          byKey[k] = normalizeCapabilities(v)
        }
        // 全局默认：Record<capability, boolean> → 能力列表。空对象 = 没配过 → null（用出厂默认）。
        const rawDefaults = defRes?.settings?.capabilityDefaults
        const userDefaults = defaultsRecordToCapabilities(rawDefaults)
        useSessionCapabilitiesStore.setState((s) => ({ byKey: { ...byKey, ...s.byKey }, userDefaults, loaded: true }))
      })
      .catch(() => useSessionCapabilitiesStore.setState({ loaded: true }))
  }
  return loading
}

/** Settings changed outside this window (a paired phone): take the stored map, keep the draft. */
export async function reloadSessionCapabilities(): Promise<void> {
  try {
    const res = (await ipcClient.invoke('settings.get', { key: 'sessionCapabilities' })) as
      | { settings?: { sessionCapabilities?: Record<string, unknown> } }
      | undefined
    const raw = res?.settings?.sessionCapabilities ?? {}
    const byKey: Record<string, CapabilityId[]> = {}
    for (const [k, v] of Object.entries(raw)) {
      byKey[k] = normalizeCapabilities(v)
    }
    const draft = useSessionCapabilitiesStore.getState().byKey[DRAFT_CAPABILITY_KEY]
    if (draft !== undefined) byKey[DRAFT_CAPABILITY_KEY] = draft
    useSessionCapabilitiesStore.setState({ byKey, loaded: true })
  } catch {
    /* keep the current map */
  }
}

function persist(byKey: Record<string, CapabilityId[]>): void {
  // Only saved sessions are remembered across restarts; drafts live in memory. Empty lists are
  // kept on purpose: they mean "the user turned everything off here".
  const entries = Object.entries(byKey).filter(([k]) => k !== DRAFT_CAPABILITY_KEY)
  const value = Object.fromEntries(entries.slice(-MAX_REMEMBERED))
  void ipcClient.invoke('settings.set', { key: 'sessionCapabilities', value }).catch(() => {})
}

/** Pure: new map with `id` switched on/off for `key` (a resulting empty list is a remembered off). */
export function toggleCapabilityIn(
  byKey: Record<string, CapabilityId[]>,
  key: string,
  id: CapabilityId,
  on: boolean,
): Record<string, CapabilityId[]> {
  const current = byKey[key] ?? userDefaultCapabilities()
  const next = on ? (current.includes(id) ? current : [...current, id]) : current.filter((c) => c !== id)
  return { ...byKey, [key]: next }
}

/** Pure: carry a draft's switches over to the session file it just became (if that has none). */
export function adoptDraftCapabilities(byKey: Record<string, CapabilityId[]>, sessionKey: string): Record<string, CapabilityId[]> | null {
  const draft = byKey[DRAFT_CAPABILITY_KEY]
  if (draft === undefined || sessionKey === DRAFT_CAPABILITY_KEY || byKey[sessionKey] !== undefined) return null
  const out = { ...byKey, [sessionKey]: draft }
  delete out[DRAFT_CAPABILITY_KEY]
  return out
}

export function setSessionBrowserMode(sessionFile: string | null | undefined, mode: 'off' | 'builtin' | 'chrome'): void {
  const key = capabilityKey(sessionFile)
  const current = capabilitiesFor(useSessionCapabilitiesStore.getState().byKey, key)
  const next: CapabilityId[] = current.filter((id) => id !== 'browser' && id !== 'chrome')
  if (mode !== 'off') next.push(mode === 'builtin' ? 'browser' : 'chrome')
  updateSessionCapabilities(sessionFile, key, next)
}

export function setSessionCapability(sessionFile: string | null | undefined, id: CapabilityId, on: boolean): void {
  const key = capabilityKey(sessionFile)
  const byKey = toggleCapabilityIn(useSessionCapabilitiesStore.getState().byKey, key, id, on)
  updateSessionCapabilities(sessionFile, key, byKey[key])
}

function updateSessionCapabilities(sessionFile: string | null | undefined, key: string, next: CapabilityId[]): void {
  const byKey = { ...useSessionCapabilitiesStore.getState().byKey, [key]: next }
  useSessionCapabilitiesStore.setState({ byKey })
  persist(byKey)
  // Switching off must take effect now, not on the next message: the live worker drops the tools
  // of a capability the moment its switch goes off (a draft has no worker yet — its switches ride
  // along with the first prompt).
  if (sessionFile) {
    const caps = withAutoBrowserCapability(capabilitiesFor(byKey, key), key)
    void ipcClient.invoke('capabilities.apply', { sessionFile, capabilities: caps }).catch(() => {})
  }
}

/** Auto-mount built-in browser tools when the project already has browser tabs open. */
export function withAutoBrowserCapability(base: readonly CapabilityId[], sessionKey: string): CapabilityId[] {
  if (base.includes('browser') || base.includes('chrome')) return [...base]
  // A stored list (even an empty one) is the user's own choice; only an untouched session follows tabs.
  if (useSessionCapabilitiesStore.getState().byKey[sessionKey] !== undefined) return [...base]
  const tabs = Object.values(useBrowserStore.getState().tabs)
  const projectKey = projectBrowserSessionKey(useUIStore.getState().currentWorkspace)
  if (tabs.length > 0 && projectKey && sessionHasBrowserTabs(tabs, projectKey)) {
    return [...base, 'browser']
  }
  return [...base]
}

let lastDraftSendAt = 0
/** A draft that sent within this window and then got a session file is that session. */
const DRAFT_ADOPT_WINDOW_MS = 15_000

/** Capabilities to send with the next message of the session currently in the composer. */
export function currentSessionCapabilities(): CapabilityId[] {
  const key = capabilityKey(useUIStore.getState().historySessionFile)
  if (key === DRAFT_CAPABILITY_KEY) {
    lastDraftSendAt = Date.now()
    return withAutoBrowserCapability(capabilitiesFor(useSessionCapabilitiesStore.getState().byKey, key), key)
  }
  // Sending a new chat creates its session file before the prompt goes out: the draft's switches
  // and any draft browser tabs belong to it.
  if (Date.now() - lastDraftSendAt < DRAFT_ADOPT_WINDOW_MS) {
    const draftTabs = Object.values(useBrowserStore.getState().tabs)
    if (sessionHasBrowserTabs(draftTabs, DRAFT_CAPABILITY_KEY)) {
      void browserActions.adoptSession(DRAFT_CAPABILITY_KEY, key).catch(() => {})
    }
  }
  const { byKey } = useSessionCapabilitiesStore.getState()
  const adopted = adoptDraftCapabilities(byKey, key)
  if (adopted) {
    useSessionCapabilitiesStore.setState({ byKey: adopted })
    persist(adopted)
    return withAutoBrowserCapability(capabilitiesFor(adopted, key), key)
  }
  return withAutoBrowserCapability(capabilitiesFor(byKey, key), key)
}

/**
 * Composer switched from `prevKey` to `nextKey`. A fresh draft has its own switches (none stored
 * yet = the default); a draft that was just sent keeps its switches under the session file it became;
 * otherwise draft switches are dropped (switching to an unrelated session must not inherit them).
 */
export function onCapabilityKeyChange(prevKey: string, nextKey: string, now = Date.now()): void {
  if (prevKey === nextKey) return
  if (prevKey === DRAFT_CAPABILITY_KEY && now - lastDraftSendAt < DRAFT_ADOPT_WINDOW_MS) {
    const draftTabs = Object.values(useBrowserStore.getState().tabs)
    if (sessionHasBrowserTabs(draftTabs, DRAFT_CAPABILITY_KEY)) {
      void browserActions.adoptSession(DRAFT_CAPABILITY_KEY, nextKey).catch(() => {})
    }
  }
  const { byKey } = useSessionCapabilitiesStore.getState()
  if (!byKey[DRAFT_CAPABILITY_KEY]) return
  if (prevKey === DRAFT_CAPABILITY_KEY && now - lastDraftSendAt < DRAFT_ADOPT_WINDOW_MS) {
    const adopted = adoptDraftCapabilities(byKey, nextKey)
    if (adopted) {
      useSessionCapabilitiesStore.setState({ byKey: adopted })
      persist(adopted)
      return
    }
  }
  const out = { ...byKey }
  delete out[DRAFT_CAPABILITY_KEY]
  useSessionCapabilitiesStore.setState({ byKey: out })
}
