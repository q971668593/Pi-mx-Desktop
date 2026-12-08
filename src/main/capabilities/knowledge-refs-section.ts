// Renders composer's quoted knowledge entries into one capabilities-section block.
// The section channel re-applies on every prompt.send and drops keys no longer present,
// so a knowledge reference is visible for exactly the turn it was quoted on — one turn,
// one authorization, nothing persisting into later turns or other sessions.

import type { KnowledgeRefPayload } from '@shared/ipc-contract'

export const KNOWLEDGE_REFS_SECTION_KEY = 'knowledge_refs'

const MAX_REFS = 8
const MAX_CONTENT_CHARS = 48_000

export function formatKnowledgeRefsSection(refs: KnowledgeRefPayload[]): string {
  const parts: string[] = [
    'KNOWLEDGE BASE REFERENCES — quoted by the user for THIS turn only.',
    'The reference cards below are the full README of entries the user selected in the composer.',
    'Apply them this turn. They are NOT automatically available on later turns: if one is needed',
    'again and the user has not re-quoted it, ask instead of assuming its content.',
  ]
  for (const ref of refs.slice(0, MAX_REFS)) {
    const version = ref.versionHash ? ` version="${ref.versionHash.slice(0, 12)}"` : ''
    const content = ref.content.length > MAX_CONTENT_CHARS
      ? `${ref.content.slice(0, MAX_CONTENT_CHARS)}\n\n[…truncated — full README in the entry folder]`
      : ref.content
    parts.push(`\n<knowledge-reference scope="${ref.scope}" name="${ref.folderName.replace(/"/g, "'")}"${version}>\n${content}\n</knowledge-reference>`)
  }
  return parts.join('\n')
}
