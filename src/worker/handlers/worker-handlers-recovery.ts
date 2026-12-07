/**
 * Crash recovery handler —— 主进程决策层判定 respawn-and-resume 后，
 * 向 worker 下发 'recoverTurn' 消息，worker 在已 init 的会话上执行尾部诊断+自愈续跑。
 *
 * 竞态防线：若会话当前已有 turn 在跑（不应发生，但防御），跳过——重复续跑会双重执行。
 */
import { errorMessage } from '@shared/error-message'
import type { WorkerIncomingMessage } from '../worker-port-types.js'
import type { WorkerReply } from '../worker-handler-types.js'
import { st, baseEvent, beginRunIdentity, emit } from '../worker-runtime.js'
import { classifyTailState, executeCrashRecovery, extractMessages } from '../worker-crash-recovery.js'

export async function handleRecoverturn(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const session = st.session
  if (!session) {
    reply({ type: 'recovery-ack', willResume: false, error: 'no-session' })
    return
  }
  if (session.isStreaming || st.agentTurnActive) {
    reply({ type: 'recovery-ack', willResume: false, error: 'already-running', skipped: true })
    return
  }
  // 先做精确尾部诊断再应答——主进程靠 willResume/tailState 记账与闭环孤儿记录。
  // 竞态防线在这里：用户抢先发的消息如果已经跑完，tailState 是 settled，直接 no-op。
  let willResume = false
  let tailState = 'unknown'
  try {
    const sm = (
      session as {
        sessionManager?: {
          getEntries?: () => Array<{ type?: string; message?: { role?: string } }>
          buildSessionContext?: () => { messages?: Array<{ role?: string }> }
        }
      }
    ).sessionManager
    // SDK 1.8 实测方法名：buildSessionContext/getEntries（没有 entries 属性）
    const messages =
      typeof sm?.buildSessionContext === 'function'
        ? (sm.buildSessionContext().messages ?? [])
        : typeof sm?.getEntries === 'function'
          ? extractMessages(sm.getEntries())
          : []
    if (messages.length > 0) {
      const tail = classifyTailState(messages as never)
      tailState = tail.kind
      willResume = tail.kind === 'awaiting-user-reply' || tail.kind === 'dangling-tool-calls'
    }
  } catch {
    // 诊断失败不等于放弃——executeCrashRecovery 会再判一次；保守起见不续跑
  }
  if (!willResume) {
    reply({ type: 'recovery-ack', willResume: false, tailState })
    return
  }
  reply({ type: 'recovery-ack', willResume: true, tailState })
  void (async () => {
    beginRunIdentity()
    st.agentTurnActive = true
    emit({ ...baseEvent(), type: 'run', phase: 'started', recovery: true })
    try {
      const result = await executeCrashRecovery(session as never)
      if (!result.resumed) {
        st.agentTurnActive = false
        emit({
          ...baseEvent(),
          type: 'recovery',
          phase: 'finished',
          recovered: false,
          tailState: result.tailState,
          text: result.error ?? `会话尾部状态「${result.tailState}」，无需续跑`,
        })
        emit({ ...baseEvent(), type: 'run', phase: 'idle' })
        return
      }
      emit({
        ...baseEvent(),
        type: 'recovery',
        phase: 'resumed',
        recovered: true,
        tailState: result.tailState,
        injectedToolResults: result.injectedToolResults,
      })
      // agentTurnActive 的清理由后续 turn 结束事件链负责（与正常 prompt 一致：
      // sendCustomMessage(triggerTurn) 会走完整个 agent 回合，turn 结束时清）
      const checkDone = setInterval(() => {
        if (!session.isStreaming) {
          clearInterval(checkDone)
          st.agentTurnActive = false
          emit({ ...baseEvent(), type: 'run', phase: 'idle' })
          emit({ ...baseEvent(), type: 'recovery', phase: 'finished', recovered: true })
        }
      }, 500)
      // 兜底：10 分钟后无条件清，避免 interval 泄漏
      setTimeout(() => {
        clearInterval(checkDone)
        if (st.agentTurnActive) {
          st.agentTurnActive = false
          emit({ ...baseEvent(), type: 'run', phase: 'idle' })
        }
      }, 10 * 60 * 1000)
    } catch (e: unknown) {
      st.agentTurnActive = false
      emit({
        ...baseEvent(),
        type: 'recovery',
        phase: 'finished',
        recovered: false,
        text: `恢复执行异常: ${errorMessage(e)}`,
      })
      emit({ ...baseEvent(), type: 'run', phase: 'idle' })
    }
  })()
}
