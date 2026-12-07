import { useEffect, useRef } from 'react'

/**
 * 自适应轮询调度器。
 *
 * 与裸 setInterval 的三点区别，每一点都直接对应实测的 CPU 浪费：
 *
 * 1. **事件流期间不轮询**——`signalActivity()` 由流式事件驱动；会话正在刷事件时，
 *    定时探测拿到的必然是同样的数据，纯属空转。静默超过 `quietMs` 后才恢复探测。
 * 2. **静默阶梯退避**——快档 → 慢档：事件流断了一阵，说明 worker 在长时间思考，
 *    此时 2 秒一次的探测只是在问一个不会变的答案。
 * 3. **页面隐藏即停**——visibilitychange 暂停；重新可见且条件仍满足时立即补一次。
 *
 * `enabled` 为 false 时不注册任何东西（调用方负责把运行条件算进来）。
 */
export function useAdaptivePoll(
  enabled: boolean,
  callback: () => void,
  opts?: {
    /** 事件静默多久后认为“没有流了”，开始按 fastMs 探测。默认 4s。 */
    quietMs?: number
    /** 事件静默期的探测间隔。默认 2000ms。 */
    fastMs?: number
    /** 持续静默超过 escalateMs 后改用 slowMs 间隔。默认 30s。 */
    escalateMs?: number
    /** 慢档间隔。默认 10s。 */
    slowMs?: number
  },
): { signalActivity: () => void } {
  const quietMs = opts?.quietMs ?? 4_000
  const fastMs = opts?.fastMs ?? 2_000
  const escalateMs = opts?.escalateMs ?? 30_000
  const slowMs = opts?.slowMs ?? 10_000

  const callbackRef = useRef(callback)
  callbackRef.current = callback
  const enabledRef = useRef(enabled)
  enabledRef.current = enabled
  const lastActivityAtRef = useRef(0)
  const timerRef = useRef<number | null>(null)
  const quietSinceRef = useRef(0)

  useEffect(() => {
    if (!enabled) return
    let disposed = false

    const clearTimer = () => {
      if (timerRef.current != null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }

    const fire = () => {
      if (disposed) return
      callbackRef.current()
    }

    const schedule = () => {
      if (disposed) return
      clearTimer()
      if (typeof document !== 'undefined' && document.hidden) return
      const now = Date.now()
      const lastActivity = lastActivityAtRef.current
      // 事件还在流：探测毫无意义，睡到安静期结束再说。
      if (lastActivity > 0 && now - lastActivity < quietMs) {
        timerRef.current = window.setTimeout(schedule, quietMs - (now - lastActivity) + 50)
        return
      }
      if (!quietSinceRef.current) quietSinceRef.current = now
      const quietFor = now - quietSinceRef.current
      const interval = quietFor > escalateMs ? slowMs : fastMs
      timerRef.current = window.setTimeout(() => {
        quietSinceRef.current = quietSinceRef.current || Date.now()
        // 复查活跃：事件可能在定时器等待期间到达——此时探测纯属重复劳动，跳过。
        const at = Date.now()
        const active = lastActivityAtRef.current
        if (quietMs > 0 && active > 0 && at - active < quietMs) {
          schedule()
          return
        }
        fire()
        schedule()
      }, interval)
    }

    const onVisibility = () => {
      if (disposed) return
      if (document.hidden) {
        clearTimer()
        return
      }
      // 重新可见：补一次探测（条件仍在时），然后恢复调度。
      if (enabledRef.current) {
        fire()
        quietSinceRef.current = 0
        schedule()
      }
    }

    quietSinceRef.current = 0
    schedule()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      disposed = true
      clearTimer()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled, quietMs, fastMs, escalateMs, slowMs])

  return {
    signalActivity: () => {
      lastActivityAtRef.current = Date.now()
      quietSinceRef.current = 0
    },
  }
}
