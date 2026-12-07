/**
 * acp_delegate 完成通知（billion-context 注入）的纯文本解析。
 *
 * 通知以「无元数据的普通 user 消息」落盘（pi-native.js 的机制，桌面端改不动内核），
 * 因此只能在文本层识别。固定格式（真实样例见会话转录本）：
 *
 *   [acp_delegate completed] **researcher** (runId `del_x`, exit 0) No delegates are currently running.
 *   [acp_delegate FAILED ⚠️] **worker** (runId `del_y`) — usage summary
 *
 * 之后是 usage 行、机器说明、任务清单、`Full result:` 路径、preview 等。
 * 展示层把这条长文压缩成一张小卡片；全文在展开时仍然完整可见。
 */

export type DelegateCompletionOutcome = 'completed' | 'failed'

export interface DelegateCompletionInfo {
  outcome: DelegateCompletionOutcome
  agent: string
  runId: string
  /** 括号内剩余说明，如 "exit 0) No delegates are currently running"——一般没有信息价值 */
  exitLabel?: string
  /** "Task: ..." 段落的首行，展开卡片时用 */
  taskFirstLine?: string
  /** "Full result: `path`" 的原文路径 */
  resultFile?: string
  /** 提取出的 preview 正文（---- 分隔线之间） */
  preview?: string
  /** "Tokens: 12,345 in, 678 out" 摘要（有的话） */
  usageSummary?: string
}

const HEADER_RE =
  /^\[acp_delegate (completed|FAILED[^\]]*)\] \*\*([^*]+)\*\* \(runId `([A-Za-z0-9._-]+)`(?:,?\s*([^)]*))?\)/

/** 整段机器说明的起点——从这里往下全是给 AI 看的框架话，卡片里不展示。 */
const MACHINE_FRAME_RE =
  /(?:^|\n)\s*(?:This is an automated system (?:message|notification)|——+\s*Session delegate usage|──+\s*Session delegate usage)/

export function parseDelegateCompletion(text: string): DelegateCompletionInfo | null {
  const trimmed = text.trimStart()
  const m = trimmed.match(HEADER_RE)
  if (!m) return null
  const outcome: DelegateCompletionOutcome = m[1].startsWith('completed') ? 'completed' : 'failed'
  const info: DelegateCompletionInfo = {
    outcome,
    agent: m[2].trim(),
    runId: m[3],
  }
  if (m[4]?.trim()) info.exitLabel = m[4].trim()

  const task = trimmed.match(/(?:^|\n)Task:\s*(.+?)(?:\n|$)/)
  if (task) info.taskFirstLine = task[1].trim().slice(0, 500)

  const file = trimmed.match(/Full result:\s*`([^`\n]+)`/)
  if (file) info.resultFile = file[1].trim()

  const usage = trimmed.match(/Tokens:\s*([\d,]+)\s*in,\s*([\d,]+)\s*out/)
  if (usage) info.usageSummary = `${usage[1]} in · ${usage[2]} out`

  // preview 在 "Result preview" 分隔线之后；样例里是 ---- 线 + 正文 + ---- 线
  const previewBlock = trimmed.match(/-{4,}\s*\n([\s\S]+?)\n-{4,}/)
  if (previewBlock) info.preview = previewBlock[1].trim().slice(0, 4000)

  return info
}

/**
 * 通知文本里「给用户看的部分」——头部一行 + 任务 + 结果路径 + preview，
 * 剥掉 usage 脚注和机器框架话。用于展开态：保留信息但不再灌输 AI 指令。
 * 解析不出结构时返回 null（调用方回退展示全文）。
 */
export function delegateCompletionUserFacingText(text: string): string | null {
  const info = parseDelegateCompletion(text)
  if (!info) return null
  // 真实文本布局是「头部 → usage/机器说明 → Task → Full result → preview」，
  // 机器说明插在中间，所以不能只截头部——逐段抽取用户关心的信息再重组。
  const parts: string[] = []
  const cut = text.search(MACHINE_FRAME_RE)
  const head = (cut >= 0 ? text.slice(0, cut) : text).trimEnd()
  if (head) parts.push(head)
  const taskBlock = text.match(/(?:^|\n)(Task:[\s\S]*?)(?=\nFull result:|\n\s*-{4,}|$)/m)
  if (taskBlock) parts.push(taskBlock[1].trimEnd())
  const fileLine = text.match(/(?:^|\n)(Full result:[^\n]*(?:\n\(use the `read`[^\n]*)?)/)
  if (fileLine) parts.push(fileLine[1].trimEnd())
  if (info.preview) parts.push(info.preview)
  return parts.length > 0 ? parts.join('\n\n') : null
}
