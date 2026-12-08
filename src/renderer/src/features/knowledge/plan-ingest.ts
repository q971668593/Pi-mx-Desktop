// Extract the delivered plan markdown from a plan_mode_complete tool call. The upstream
// extension's output shape is not formally specified, so we probe defensively and pick the
// longest markdown-ish string — preferring explicit plan fields when they exist.

const CANDIDATE_KEYS = ['plan', 'markdown', 'content', 'document', 'body', 'implementationPlan']

function* stringsOf(value: unknown, depth: number): Generator<{ key?: string; text: string }> {
  if (depth < 0 || value == null) return
  if (typeof value === 'string') {
    yield { text: value }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) yield* stringsOf(item, depth - 1)
    return
  }
  if (typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (typeof child === 'string' && CANDIDATE_KEYS.includes(key)) {
        yield { key, text: child }
      } else {
        yield* stringsOf(child, depth - 1)
      }
    }
  }
}

function looksLikePlan(text: string): boolean {
  if (text.length < 120) return false
  // headings or numbered structure — plan documents are structured markdown
  return /^#{1,3}\s/m.test(text) || /^\s*#{1,6}\s|\n#{1,6}\s/m.test(text) || /\n\s*[-*]\s|\n\s*\d+\.\s/.test(text)
}

function parseMaybeJson(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return undefined
  }
}

/**
 * Best-effort plan extraction. Returns undefined when nothing looks like a plan document —
 * callers hide the ingest button rather than offering to save noise.
 */
export function extractPlanMarkdown(toolArgs: unknown, toolOutput: string): { markdown: string; title?: string } | undefined {
  const sources: unknown[] = []
  if (toolOutput) {
    const parsed = parseMaybeJson(toolOutput)
    sources.push(parsed ?? toolOutput)
  }
  if (toolArgs) {
    sources.push(typeof toolArgs === 'string' ? parseMaybeJson(toolArgs) ?? toolArgs : toolArgs)
  }

  let best: { text: string; score: number } | undefined
  for (const source of sources) {
    for (const hit of stringsOf(source, 4)) {
      if (!looksLikePlan(hit.text)) continue
      const score = hit.text.length + (hit.key ? 10000 : 0)
      if (!best || score > best.score) best = { text: hit.text, score }
    }
  }
  if (!best) return undefined

  const firstHeading = best.text.match(/^#{1,6}\s+(.+)$/m)?.[1]?.trim()
  return { markdown: best.text, title: firstHeading && firstHeading.length <= 60 ? firstHeading.replace(/[#*`]/g, '').trim() : undefined }
}
