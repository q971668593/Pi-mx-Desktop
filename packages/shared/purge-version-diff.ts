/**
 * 人设快照的行级差异（破甲 › 版本 › 对比）。
 *
 * 为什么不复用 computeCompactDiff：那是给一句话润色用的 token 级 LCS，25 KB 的人设
 * 词元数会直接触发它的整块 fallback（before 全文 del + after 全文 add），看着像全删全加。
 * 这里按行做 LCS，行数超阈值退化成「公共前后缀 + 中间整块替换」，保证永远能出结果。
 */
export interface PurgeDiffLine {
  type: 'equal' | 'add' | 'del'
  text: string
  /** 旧文本行号（1 起；add 行为 0） */
  beforeLine: number
  /** 新文本行号（1 起；del 行为 0） */
  afterLine: number
}

export interface PurgeDiffResult {
  lines: PurgeDiffLine[]
  added: number
  removed: number
  /** 是否因为行数过多退化成粗粒度对比 */
  coarse: boolean
}

/** 行数超过这个值就不做 LCS（1500×1500 的表约 9 MB，再大不值得）。 */
export const PURGE_DIFF_MAX_LINES = 1500

function splitLines(text: string): string[] {
  if (!text) return []
  const normalized = text.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  // 末尾换行不算额外的空行，但内部空行保留
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function coarseDiff(before: string[], after: string[]): PurgeDiffResult {
  const limit = Math.min(before.length, after.length)
  let head = 0
  while (head < limit && before[head] === after[head]) head += 1
  let tail = 0
  while (tail < limit - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1

  const lines: PurgeDiffLine[] = []
  let added = 0
  let removed = 0
  for (let i = 0; i < head; i += 1) {
    lines.push({ type: 'equal', text: before[i]!, beforeLine: i + 1, afterLine: i + 1 })
  }
  for (let i = head; i < before.length - tail; i += 1) {
    lines.push({ type: 'del', text: before[i]!, beforeLine: i + 1, afterLine: 0 })
    removed += 1
  }
  for (let i = head; i < after.length - tail; i += 1) {
    lines.push({ type: 'add', text: after[i]!, beforeLine: 0, afterLine: i + 1 })
    added += 1
  }
  for (let i = before.length - tail; i < before.length; i += 1) {
    lines.push({ type: 'equal', text: before[i]!, beforeLine: i + 1, afterLine: i - (before.length - after.length) + 1 })
  }
  return { lines, added, removed, coarse: true }
}

/**
 * 行级 LCS diff。before = 快照、after = 当前（或反过来）。
 * 返回值里 equal 行两边行号都有；del 只有 beforeLine；add 只有 afterLine。
 */
export function diffPurgeText(before: string, after: string, options?: { maxLines?: number }): PurgeDiffResult {
  const a = splitLines(before)
  const b = splitLines(after)
  const maxLines = options?.maxLines ?? PURGE_DIFF_MAX_LINES
  if (a.length === 0 && b.length === 0) return { lines: [], added: 0, removed: 0, coarse: false }
  if (a.length === b.length && a.every((line, i) => line === b[i])) {
    return {
      lines: a.map((text, i) => ({ type: 'equal' as const, text, beforeLine: i + 1, afterLine: i + 1 })),
      added: 0,
      removed: 0,
      coarse: false,
    }
  }
  if (a.length > maxLines || b.length > maxLines) return coarseDiff(a, b)

  const n = a.length
  const m = b.length
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }

  const lines: PurgeDiffLine[] = []
  let added = 0
  let removed = 0
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ type: 'equal', text: a[i]!, beforeLine: i + 1, afterLine: j + 1 })
      i += 1
      j += 1
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      lines.push({ type: 'del', text: a[i]!, beforeLine: i + 1, afterLine: 0 })
      removed += 1
      i += 1
    } else {
      lines.push({ type: 'add', text: b[j]!, beforeLine: 0, afterLine: j + 1 })
      added += 1
      j += 1
    }
  }
  while (i < n) {
    lines.push({ type: 'del', text: a[i]!, beforeLine: i + 1, afterLine: 0 })
    removed += 1
    i += 1
  }
  while (j < m) {
    lines.push({ type: 'add', text: b[j]!, beforeLine: 0, afterLine: j + 1 })
    added += 1
    j += 1
  }
  return { lines, added, removed, coarse: false }
}
