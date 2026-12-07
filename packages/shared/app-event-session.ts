import type { AppEvent } from './app-events'

export type SessionScopedAppEvent = Exclude<AppEvent, { type: 'sdk-install-progress' | 'sdk-runtime-changed' | 'adapter-catalog-changed' | 'remote-settings-changed' | 'model-auth' | 'session-model-apply-failed' }>

export function isSessionScopedAppEvent(event: AppEvent): event is SessionScopedAppEvent {
  return (
    event.type !== 'sdk-install-progress' &&
    event.type !== 'sdk-runtime-changed' &&
    event.type !== 'adapter-catalog-changed' &&
    event.type !== 'remote-settings-changed' &&
    event.type !== 'model-auth' &&
    // A notification event: it carries a sessionFile but must never mutate session state.
    event.type !== 'session-model-apply-failed' &&
    // canvas-* 事件是 AI 画布移植的宿主工具协议（混在 ipc:events 总线里下发，
    // 因为 preload 不可改、无专用通道），不属于会话事件流，绝不能进 applyAppEvent 管线。
    !event.type.startsWith('canvas-')
  )
}

export function appEventSessionId(event: AppEvent): string | undefined {
  if (!isSessionScopedAppEvent(event)) return undefined
  return event.sessionId
}

export function appEventSessionFile(event: AppEvent): string | undefined {
  if (!isSessionScopedAppEvent(event)) return undefined
  return event.sessionFile
}