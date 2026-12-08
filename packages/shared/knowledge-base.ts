// Knowledge base — shared types + README frontmatter parsing/serialization.
//
// Entry format: one knowledge entry = one folder. The folder name is the display name.
// `README.md` is mandatory and is the only reading/quoting surface; other files are optional cargo.
// Optional `tags`/`summary` live in the README YAML-ish frontmatter (flat keys only), so entries
// stay portable and the search index can always be rebuilt from the folders themselves.
// `.knowledge-entry.json` is an optional sidecar written by the app for stable identity/history
// (id, createdAt, source). Externally created entries simply don't have one.

export type KnowledgeScope = 'project' | 'global'

export const KNOWLEDGE_PROJECT_DIR = '.文档/知识库'
export const KNOWLEDGE_README = 'README.md'
export const KNOWLEDGE_SIDECAR = '.knowledge-entry.json'
export const KNOWLEDGE_ARCHIVE_DIR = '_archive'
/** README larger than this is still readable in the panel but refuses direct quoting. */
export const KNOWLEDGE_README_MAX_BYTES = 512 * 1024

export interface KnowledgeFrontmatter {
  tags: string[]
  summary: string
  /** Unknown keys are preserved so save round-trips don't silently drop user fields. */
  extra: Record<string, string>
}

export interface KnowledgeEntryMeta {
  /** Stable id when the app wrote a sidecar; otherwise falls back to `folder:<folderName>`. */
  id: string
  scope: KnowledgeScope
  /** Folder name = display name in the flat list. */
  folderName: string
  /** Absolute path of the entry folder. */
  dirPath: string
  tags: string[]
  summary: string
  archived: boolean
  readmeMissing: boolean
  /** True when README exists but exceeds KNOWLEDGE_README_MAX_BYTES. */
  readmeTooLarge: boolean
  readmeBytes: number
  /** sha256 of README.md bytes, empty when unreadable. Pins quotes to what was sent. */
  versionHash: string
  createdAt?: number
  modifiedAt?: number
}

export interface KnowledgeEntryDetail extends KnowledgeEntryMeta {
  /** README body with frontmatter stripped. */
  content: string
  /** Raw README text including frontmatter, for the ingest editor. */
  rawContent: string
}

export interface KnowledgeSidecar {
  id: string
  createdAt: number
  source?: string
  copiedFrom?: { scope: KnowledgeScope; folderName: string; versionHash?: string }
}

// ── frontmatter parsing (flat-key YAML subset: scalar, [inline array], - block array) ──

// Consumes the closing fence plus at most one following blank line so the body starts at content.
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n(?:\r?\n)?/

function unquote(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  return trimmed
}

function parseFrontmatterBlock(block: string): KnowledgeFrontmatter {
  const tags: string[] = []
  let summary = ''
  const extra: Record<string, string> = {}
  let pendingArrayKey: string | null = null
  for (const rawLine of block.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith('#')) continue
    const itemMatch = rawLine.match(/^\s+-\s+(.*)$/)
    if (itemMatch && pendingArrayKey) {
      const value = unquote(itemMatch[1])
      if (value && pendingArrayKey === 'tags') tags.push(value)
      continue
    }
    pendingArrayKey = null
    const kvMatch = rawLine.match(/^([A-Za-z_][\w-]*):\s*(.*)$/)
    if (!kvMatch) continue
    const [, key, rawValue] = kvMatch
    const value = unquote(rawValue)
    if (key === 'tags') {
      if (!rawValue.trim()) {
        pendingArrayKey = 'tags'
      } else if (rawValue.trim().startsWith('[')) {
        const inner = rawValue.trim().replace(/^\[/, '').replace(/\]\s*$/, '')
        for (const part of inner.split(',')) {
          const tag = unquote(part)
          if (tag) tags.push(tag)
        }
      }
    } else if (key === 'summary') {
      summary = value
    } else if (value || rawValue.trim()) {
      extra[key] = value
    } else {
      // flat unknown key with empty value — ignore (nested maps are out of scope for v1)
    }
  }
  return { tags, summary, extra }
}

export function parseKnowledgeReadme(raw: string): { frontmatter: KnowledgeFrontmatter; body: string } {
  const match = raw.match(FRONTMATTER_RE)
  if (!match) {
    return { frontmatter: { tags: [], summary: '', extra: {} }, body: raw }
  }
  return { frontmatter: parseFrontmatterBlock(match[1]), body: raw.slice(match[0].length) }
}

function quoteIfNeeded(value: string): string {
  return /[:#\[\]",\n]|^\s|\s$/.test(value) ? `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : value
}

/** Serialize tags/summary into the standard frontmatter block. Empty meta yields no block. */
export function serializeKnowledgeFrontmatter(meta: { tags?: string[]; summary?: string }): string {
  const tags = (meta.tags ?? []).map((tag) => tag.trim()).filter(Boolean).slice(0, 24)
  const summary = (meta.summary ?? '').replace(/\r?\n/g, ' ').trim().slice(0, 300)
  if (!tags.length && !summary) return ''
  let block = '---\n'
  if (tags.length) {
    block += 'tags:\n'
    for (const tag of tags) block += `  - ${quoteIfNeeded(tag)}\n`
  }
  if (summary) block += `summary: ${quoteIfNeeded(summary)}\n`
  block += '---\n\n'
  return block
}

/** Replace or drop the frontmatter of a README body, preserving the body verbatim. */
export function composeKnowledgeReadme(body: string, meta: { tags?: string[]; summary?: string }): string {
  const stripped = parseKnowledgeReadme(body).body.replace(/^\s*\n/, '')
  return serializeKnowledgeFrontmatter(meta) + stripped
}

/** Lowercase substring match over folder name, tags and summary — the v1 search surface. */
export function knowledgeEntryMatches(entry: Pick<KnowledgeEntryMeta, 'folderName' | 'tags' | 'summary'>, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return (
    entry.folderName.toLowerCase().includes(needle) ||
    entry.summary.toLowerCase().includes(needle) ||
    entry.tags.some((tag) => tag.toLowerCase().includes(needle))
  )
}

/** Score entries for ranking: name match > tag match > summary match. Higher is better. */
export function knowledgeEntryScore(entry: Pick<KnowledgeEntryMeta, 'folderName' | 'tags' | 'summary'>, query: string): number {
  const needle = query.trim().toLowerCase()
  if (!needle) return 0
  const name = entry.folderName.toLowerCase()
  if (name === needle) return 100
  if (name.startsWith(needle)) return 60
  if (name.includes(needle)) return 40
  if (entry.tags.some((tag) => tag.toLowerCase().includes(needle))) return 20
  if (entry.summary.toLowerCase().includes(needle)) return 10
  return 0
}
