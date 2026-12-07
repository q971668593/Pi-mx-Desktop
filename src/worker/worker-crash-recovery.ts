/**
 * Crash recovery executor —— 崩溃会话的尾部诊断与自愈续跑（worker 侧）
 *
 * 技术前提（全部由 spike-dangling-toolcall 实验验证，见 .文档/AI产物/验证/crash-self-heal/）：
 *  - 崩溃在工具执行中途时，jsonl 尾部是 assistant（带 toolCalls、无配对 toolResult），
 *    SDK 的 convertToLlm 原样透传不做任何修复——直接发给 API 必 400
 *  - 修复：sessionManager.appendMessage 注入合成 toolResult（isError + 中断说明）补齐配对
 *  - 续跑通道唯一正确解：session.sendCustomMessage({customType:'crash-recovery', display:false},
 *    {triggerTurn:true})——写 custom 条目（时间线隐藏）、convertToLlm 转 user role（模型可见），
 *    不会污染用户消息历史（steer/prompt 都会）
 *
 * 尾部三态（判错会重复执行用户已完成的工作，必须精确）：
 *  - user 未回复 → 直接 triggerTurn 续跑
 *  - assistant 带未配对 toolCalls → 先注入合成 toolResult 再续跑
 *  - assistant 已收尾 / 有完整 toolResult 收尾 → 无需续跑
 */

export type TailState =
  | { kind: 'awaiting-user-reply' }
  | { kind: 'dangling-tool-calls'; toolCalls: Array<{ id: string; name: string }> }
  | { kind: 'settled' }
  | { kind: 'empty' }

interface JsonlMessageContentItem {
  type?: string
  id?: string
  name?: string
  toolCallId?: string
}

interface JsonlMessage {
  role?: string
  content?: JsonlMessageContentItem[] | string
  toolCallId?: string
}

interface JsonlEntry {
  type?: string
  message?: JsonlMessage
}

/**
 * 从消息序列判定尾部状态。传入的是按序的消息数组（只含 type==='message' 的条目消息）。
 */
function collectAnsweredIds(messages: JsonlMessage[]): Set<string> {
  const answered = new Set<string>()
  for (const m of messages) {
    if (m.role === 'toolResult') {
      if (typeof m.toolCallId === 'string') answered.add(m.toolCallId)
      const c = Array.isArray(m.content) ? m.content : []
      for (const item of c) {
        if (typeof item.toolCallId === 'string') answered.add(item.toolCallId)
      }
    }
  }
  return answered
}

function danglingIn(messages: JsonlMessage[]): Array<{ id: string; name: string }> {
  const answered = collectAnsweredIds(messages)
  const dangling: Array<{ id: string; name: string }> = []
  for (const m of messages) {
    if (m.role !== 'assistant') continue
    const content = Array.isArray(m.content) ? m.content : []
    for (const c of content) {
      if (c.type === 'toolCall' && typeof c.id === 'string' && !answered.has(c.id)) {
        dangling.push({ id: c.id, name: typeof c.name === 'string' ? c.name : 'tool' })
      }
    }
  }
  return dangling
}

export function classifyTailState(messages: JsonlMessage[]): TailState {
  if (messages.length === 0) return { kind: 'empty' }
  const last = messages[messages.length - 1]
  // 无论尾部是什么角色，先扫全序列的悬空调用——真实场景：一个 assistant 块并行发起多个
  // 工具调用，进程死在第二个执行中途，此时尾部是已完成的 toolResult，但 t2 永远等不到结果，
  // 不补配对 API 必拒。
  const dangling = danglingIn(messages)
  if (dangling.length > 0) return { kind: 'dangling-tool-calls', toolCalls: dangling }
  if (last.role === 'user') return { kind: 'awaiting-user-reply' }
  if (last.role === 'toolResult') {
    // toolResult 收尾：所有调用都有结果但模型还没回话——正是崩溃中断的位置，续跑
    return { kind: 'awaiting-user-reply' }
  }
  return { kind: 'settled' }
}

/**
 * 从会话 jsonl 原始条目数组提取消息序列（忽略 compaction/summary 等非 message 条目的细节，
 * 用 buildContextEntries 的语义更安全，但这里只需要尾部形态——直接过滤 type==='message'）。
 */
export function extractMessages(entries: JsonlEntry[]): JsonlMessage[] {
  return entries.filter((e) => e.type === 'message' && e.message).map((e) => e.message as JsonlMessage)
}

export interface RecoveryRunResult {
  tailState: TailState['kind']
  injectedToolResults: number
  resumed: boolean
  error?: string
}

/**
 * 在已 open 的 session 上执行自愈。返回执行结果供主进程记账与 UI 展示。
 * 约定：调用方保证只在「决策层判定 respawn-and-resume」后调用本函数。
 */
export async function executeCrashRecovery(session: {
  sessionManager: {
    appendMessage: (message: unknown) => string
    entries?: unknown
    buildContext?: () => { messages?: Array<{ role?: string }> }
  }
  sendCustomMessage: (
    message: { customType: string; content: Array<{ type: string; text: string }>; display: boolean },
    options: { triggerTurn: boolean },
  ) => Promise<void>
}): Promise<RecoveryRunResult> {
  // 读取尾部：buildSessionContext() 给出按当前 leaf 路径过滤后的消息序列
  // （不能用全量 entries——树状历史里旧分支的尾部会误判）。SDK 1.8 实测方法名
  // 是 buildSessionContext/getEntries，没有 entries 属性也没有 buildContext。
  const sm = session.sessionManager as unknown as {
    getEntries?: () => JsonlEntry[]
    buildSessionContext?: () => { messages?: JsonlMessage[] }
  }
  let messages: JsonlMessage[]
  if (typeof sm.buildSessionContext === 'function') {
    messages = sm.buildSessionContext().messages ?? []
  } else if (typeof sm.getEntries === 'function') {
    messages = extractMessages(sm.getEntries())
  } else {
    return { tailState: 'empty', injectedToolResults: 0, resumed: false, error: 'no-entry-source' }
  }

  const tail = classifyTailState(messages)

  if (tail.kind === 'empty' || tail.kind === 'settled') {
    return { tailState: tail.kind, injectedToolResults: 0, resumed: false }
  }

  let injected = 0
  // 悬空修复：每个未配对 toolCall 注入合成 toolResult
  if (tail.kind === 'dangling-tool-calls') {
    for (const tc of tail.toolCalls) {
      try {
        session.sessionManager.appendMessage({
          role: 'toolResult',
          toolCallId: tc.id,
          toolName: tc.name,
          content: [
            {
              type: 'text',
              text: '[工具执行因进程中断未完成，结果未知。请根据情况重新执行该步骤，或换个方式继续完成任务。]',
            },
          ],
          isError: true,
          timestamp: Date.now(),
        })
        injected += 1
      } catch (e) {
        return {
          tailState: tail.kind,
          injectedToolResults: injected,
          resumed: false,
          error: `inject-toolResult-failed: ${e instanceof Error ? e.message : String(e)}`,
        }
      }
    }
  }

  // 续跑：custom 通道触发新一轮 turn
  try {
    const recoveryText =
      '[系统恢复] 刚才的进程异常中断，你的上一次回复没有完成。请从断点继续完成用户交给你的任务：' +
      '检查当前状态，跳过已经完成的部分，继续未完成的工作。' +
      (injected > 0 ? '注意：有工具调用因中断没有返回结果，已标记为失败——如需其结果请重新执行。' : '')
    await session.sendCustomMessage(
      {
        customType: 'crash-recovery',
        content: [{ type: 'text', text: recoveryText }],
        display: false,
      },
      { triggerTurn: true },
    )
    return { tailState: tail.kind, injectedToolResults: injected, resumed: true }
  } catch (e) {
    return {
      tailState: tail.kind,
      injectedToolResults: injected,
      resumed: false,
      error: `trigger-turn-failed: ${e instanceof Error ? e.message : String(e)}`,
    }
  }
}
