/**
 * T7.6 本地状态 KV 的 IPC handler。
 *
 * 安全边界：namespace 必须在白名单内（KV_NAMESPACES）——渲染进程不能借这些通道
 * 写任意内部键；值有大小上限（草稿可能带图，窗口几何很小，统一 512KB）。
 */
import { registerHandlerWithSchema } from '../registry'
import { kvDeleteSchema, kvGetSchema, kvSetSchema } from '../schemas'
import { getKvStore } from '../../storage/kv-singleton'
import { KV_NAMESPACES } from '../../storage/kv-store'

const MAX_VALUE_BYTES = 512 * 1024

function validate(namespace: unknown, key: unknown): { ok: true; ns: string; k: string } | { ok: false; error: string } {
  const ns = String(namespace || '').trim()
  const k = String(key || '').trim()
  if (!ns || !k) return { ok: false, error: '缺少 namespace 或 key' }
  // 审查修复：\x1f 是 kv-store 复合键的分隔符——key 带它会错位解析 name/key 边界，必须拒绝
  if (k.includes('\x1f')) return { ok: false, error: 'key 含非法字符' }
  if (!(KV_NAMESPACES as readonly string[]).includes(ns)) return { ok: false, error: `namespace 不在白名单: ${ns}` }
  return { ok: true, ns, k }
}

export function registerLocalStateHandlers(): void {
  registerHandlerWithSchema('ipc:kv.get', kvGetSchema, async (req) => {
    const v = validate(req.namespace, req.key)
    if (!v.ok) return { ok: false, error: v.error }
    return { ok: true, value: getKvStore().get(v.ns, v.k) ?? null }
  })

  registerHandlerWithSchema('ipc:kv.set', kvSetSchema, async (req) => {
    const v = validate(req.namespace, req.key)
    if (!v.ok) return { ok: false, error: v.error }
    let size = 0
    try {
      size = JSON.stringify(req.value)?.length ?? 0
    } catch {
      return { ok: false, error: 'value 不可序列化' }
    }
    if (size > MAX_VALUE_BYTES) return { ok: false, error: `value 超过 ${MAX_VALUE_BYTES} 字节上限` }
    try {
      getKvStore().set(v.ns, v.k, req.value)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })

  registerHandlerWithSchema('ipc:kv.delete', kvDeleteSchema, async (req) => {
    const v = validate(req.namespace, req.key)
    if (!v.ok) return { ok: false, error: v.error }
    try {
      getKvStore().remove(v.ns, v.k)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })
}
