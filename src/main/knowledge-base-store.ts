// Knowledge base file store — the fs layer behind the knowledge IPC handlers.
//
// Layout per scope root:
//   <root>/<Entry Folder>/README.md            mandatory reading surface
//   <root>/<Entry Folder>/<other files>        optional cargo (never read for browse/quote)
//   <root>/<Entry Folder>/.knowledge-entry.json  optional app sidecar (stable id / history)
//   <root>/_archive/<Entry Folder>/…           archived entries (hidden from default search)
//
// Writes are atomic (tmp + rename), serialized per entry path, and never silently overwrite a
// same-named entry — the caller picks new-version / save-as / overwrite explicitly.

import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  KNOWLEDGE_ARCHIVE_DIR,
  KNOWLEDGE_README,
  KNOWLEDGE_README_MAX_BYTES,
  KNOWLEDGE_SIDECAR,
  composeKnowledgeReadme,
  knowledgeEntryMatches,
  knowledgeEntryScore,
  parseKnowledgeReadme,
  type KnowledgeEntryDetail,
  type KnowledgeEntryMeta,
  type KnowledgeScope,
  type KnowledgeSidecar,
} from '@shared/knowledge-base'
import { isInsideDir, knowledgeGlobalRecommendedPath, resolveKnowledgeGlobalRoot, resolveKnowledgeRoot } from './knowledge-base-paths'

export type KnowledgeErrorCode =
  | 'missing_project_root'
  | 'library_not_configured'
  | 'library_unavailable'
  | 'entry_not_found'
  | 'readme_missing'
  | 'readme_too_large'
  | 'invalid_name'
  | 'already_exists'
  | 'outside_library'
  | 'source_missing'
  | 'io_error'

export interface KnowledgeOpError {
  ok: false
  error: KnowledgeErrorCode
  message?: string
  /** Present when the global library is missing: where we suggest creating it. */
  recommendedPath?: string
}

export interface KnowledgeRootInfo {
  scope: KnowledgeScope
  root: string | null
  source?: 'custom' | 'default-sibling' | 'default-dev'
  configured: boolean
  error?: string
  message?: string
  recommendedPath?: string
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK)
    return true
  } catch {
    return false
  }
}

export function sanitizeFolderName(name: string): string | null {
  const trimmed = name.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\.+$/, '').trim()
  if (!trimmed || trimmed.length > 80) return null
  if (trimmed === KNOWLEDGE_ARCHIVE_DIR || trimmed === '.' || trimmed === '..') return null
  return trimmed
}

/** Serialize writes per entry directory so concurrent saves can't interleave tmp files. */
const writeChains = new Map<string, Promise<unknown>>()
function serializeWrite<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = writeChains.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(task)
  writeChains.set(key, next)
  void next.finally(() => {
    if (writeChains.get(key) === next) writeChains.delete(key)
  })
  return next
}

async function atomicWriteFile(path: string, content: string | Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${randomUUID()}.tmp`
  await writeFile(tmp, content)
  await rename(tmp, path)
}

interface RootOk {
  ok: true
  root: string
  source?: 'custom' | 'default-sibling' | 'default-dev'
}

async function resolveScopeRoot(scope: KnowledgeScope, projectRoot?: string): Promise<RootOk | KnowledgeOpError> {
  const resolved = await resolveKnowledgeRoot(scope, projectRoot)
  if ('root' in resolved) {
    let source: RootOk['source']
    if (scope === 'global') {
      const globalResolution = await resolveKnowledgeGlobalRoot()
      if (globalResolution.kind === 'ready') source = globalResolution.source
    }
    return { ok: true, root: resolved.root, source }
  }
  if (resolved.error === 'missing_project_root') return { ok: false, error: 'missing_project_root' }
  const failure = resolved.error as Exclude<typeof resolved.error, string>
  if (failure.kind === 'not-configured') {
    return { ok: false, error: 'library_not_configured', recommendedPath: failure.recommendedPath }
  }
  return { ok: false, error: 'library_unavailable', message: failure.kind === 'invalid' ? failure.message : undefined }
}

function entryDir(root: string, folderName: string, archived: boolean): string {
  return archived ? join(root, KNOWLEDGE_ARCHIVE_DIR, folderName) : join(root, folderName)
}

async function readSidecar(dir: string): Promise<KnowledgeSidecar | null> {
  try {
    const parsed = JSON.parse(await readFile(join(dir, KNOWLEDGE_SIDECAR), 'utf8')) as KnowledgeSidecar
    return typeof parsed?.id === 'string' ? parsed : null
  } catch {
    return null
  }
}

async function statOptional(path: string) {
  try {
    return await stat(path)
  } catch {
    return null
  }
}

async function scanEntry(root: string, folderName: string, archived: boolean): Promise<KnowledgeEntryMeta | null> {
  const dir = entryDir(root, folderName, archived)
  const info = await statOptional(dir)
  if (!info?.isDirectory()) return null
  const readmePath = join(dir, KNOWLEDGE_README)
  const readmeStat = await statOptional(readmePath)
  let tags: string[] = []
  let summary = ''
  let versionHash = ''
  if (readmeStat?.isFile() && readmeStat.size <= KNOWLEDGE_README_MAX_BYTES) {
    try {
      const buffer = await readFile(readmePath)
      versionHash = sha256(buffer)
      const parsed = parseKnowledgeReadme(buffer.toString('utf8'))
      tags = parsed.frontmatter.tags
      summary = parsed.frontmatter.summary
    } catch {
      /* unreadable README surfaces as missing metadata, not a scan failure */
    }
  } else if (readmeStat?.isFile()) {
    try {
      // Oversized READMEs still get a version pin, but the frontmatter parse is skipped.
      versionHash = sha256(await readFile(readmePath))
    } catch {
      /* ignore */
    }
  }
  const sidecar = await readSidecar(dir)
  return {
    id: sidecar?.id ?? `folder:${archived ? `${KNOWLEDGE_ARCHIVE_DIR}/` : ''}${folderName}`,
    scope: 'project',
    folderName,
    dirPath: dir,
    tags,
    summary,
    archived,
    readmeMissing: !readmeStat?.isFile(),
    readmeTooLarge: !!readmeStat?.isFile() && readmeStat.size > KNOWLEDGE_README_MAX_BYTES,
    readmeBytes: readmeStat?.isFile() ? readmeStat.size : 0,
    versionHash,
    createdAt: sidecar?.createdAt,
    modifiedAt: readmeStat?.mtimeMs ?? info.mtimeMs,
  }
}

async function scanRoot(root: string, scope: KnowledgeScope, includeArchived: boolean): Promise<KnowledgeEntryMeta[]> {
  const entries: KnowledgeEntryMeta[] = []
  const scanLevel = async (container: string, archived: boolean) => {
    let dirents
    try {
      dirents = await readdir(container, { withFileTypes: true })
    } catch {
      return
    }
    for (const dirent of dirents) {
      if (!dirent.isDirectory() || dirent.name.startsWith('.') || dirent.name === KNOWLEDGE_ARCHIVE_DIR) continue
      const meta = await scanEntry(root, dirent.name, archived)
      if (meta) entries.push({ ...meta, scope })
    }
  }
  await scanLevel(root, false)
  if (includeArchived) await scanLevel(join(root, KNOWLEDGE_ARCHIVE_DIR), true)
  entries.sort((a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0))
  return entries
}

export interface KnowledgeListInput {
  projectRoot?: string
  query?: string
  includeArchived?: boolean
  scopes?: KnowledgeScope[]
}

export interface KnowledgeListResult {
  ok: true
  entries: KnowledgeEntryMeta[]
  roots: Record<KnowledgeScope, KnowledgeRootInfo>
}

/** Browse/search both libraries. Missing libraries degrade to an empty list plus root status — never an error. */
export async function listKnowledgeEntries(input: KnowledgeListInput): Promise<KnowledgeListResult> {
  const scopes = input.scopes ?? ['project', 'global']
  const entries: KnowledgeEntryMeta[] = []
  const roots = {} as Record<KnowledgeScope, KnowledgeRootInfo>
  for (const scope of scopes) {
    const resolution = await resolveScopeRoot(scope, input.projectRoot)
    if (!resolution.ok) {
      roots[scope] = {
        scope,
        root: null,
        configured: false,
        error: resolution.error,
        message: resolution.message,
        recommendedPath: resolution.recommendedPath,
      }
      continue
    }
    roots[scope] = { scope, root: resolution.root, source: resolution.source, configured: await pathExists(resolution.root) }
    if (!roots[scope].configured) continue
    const scanned = await scanRoot(resolution.root, scope, !!input.includeArchived)
    entries.push(...scanned)
  }
  const query = (input.query ?? '').trim()
  const filtered = query
    ? entries
        .filter((entry) => knowledgeEntryMatches(entry, query))
        .sort((a, b) => knowledgeEntryScore(b, query) - knowledgeEntryScore(a, query))
    : entries
  return { ok: true, entries: filtered, roots }
}

export interface KnowledgeLocateInput {
  scope: KnowledgeScope
  projectRoot?: string
  folderName: string
  archived?: boolean
}

async function locateEntry(input: KnowledgeLocateInput): Promise<{ root: string; dir: string } | KnowledgeOpError> {
  const resolution = await resolveScopeRoot(input.scope, input.projectRoot)
  if (!resolution.ok) return resolution
  const dir = entryDir(resolution.root, input.folderName, !!input.archived)
  if (!isInsideDir(resolution.root, dir)) return { ok: false, error: 'outside_library' }
  if (!(await statOptional(dir))?.isDirectory()) return { ok: false, error: 'entry_not_found' }
  return { root: resolution.root, dir }
}

/** Absolute dir of an existing entry — for shell open/export, no README parsing involved. */
export async function resolveKnowledgeEntryDir(input: KnowledgeLocateInput): Promise<KnowledgeOpError | { ok: true; dir: string }> {
  const located = await locateEntry(input)
  if ('error' in located) return located
  return { ok: true, dir: located.dir }
}

export type KnowledgeReadResult = KnowledgeOpError | { ok: true; entry: KnowledgeEntryDetail }

export async function readKnowledgeEntry(input: KnowledgeLocateInput): Promise<KnowledgeReadResult> {
  const located = await locateEntry(input)
  if ('error' in located) return located
  const meta = await scanEntry(located.root, input.folderName, !!input.archived)
  if (!meta) return { ok: false, error: 'entry_not_found' }
  meta.scope = input.scope
  if (meta.readmeMissing) return { ok: false, error: 'readme_missing' }
  if (meta.readmeTooLarge) return { ok: false, error: 'readme_too_large' }
  const rawContent = await readFile(join(located.dir, KNOWLEDGE_README), 'utf8')
  const parsed = parseKnowledgeReadme(rawContent)
  return { ok: true, entry: { ...meta, content: parsed.body, rawContent } }
}

export interface KnowledgeSaveInput {
  scope: KnowledgeScope
  projectRoot?: string
  folderName: string
  /** Full README body (frontmatter optional — tags/summary are (re)composed from the meta fields). */
  body: string
  tags?: string[]
  summary?: string
  /** What to do when an active entry with the same folder name exists. Default: fail with already_exists. */
  conflict?: 'fail' | 'overwrite'
  /** Rename target for an existing entry (move folder, preserving sidecar). */
  renameFrom?: string
  source?: string
}

export type KnowledgeSaveResult = KnowledgeOpError | { ok: true; entry: KnowledgeEntryMeta }

export async function saveKnowledgeEntry(input: KnowledgeSaveInput): Promise<KnowledgeSaveResult> {
  const folderName = sanitizeFolderName(input.folderName)
  if (!folderName) return { ok: false, error: 'invalid_name' }
  const resolution = await resolveScopeRoot(input.scope, input.projectRoot)
  if (!resolution.ok) return resolution
  const root = resolution.root
  const dir = entryDir(root, folderName, false)
  if (!isInsideDir(root, dir)) return { ok: false, error: 'outside_library' }

  return serializeWrite(dir, async () => {
    if (input.renameFrom) {
      const fromName = sanitizeFolderName(input.renameFrom)
      if (!fromName) return { ok: false, error: 'invalid_name' } as const
      const fromDir = entryDir(root, fromName, false)
      if (!(await statOptional(fromDir))?.isDirectory()) return { ok: false, error: 'entry_not_found' } as const
      if (fromDir !== dir && (await pathExists(dir))) return { ok: false, error: 'already_exists' } as const
      if (fromDir !== dir) await rename(fromDir, dir)
    }
    const existed = await statOptional(dir)
    if (existed?.isDirectory() && !input.renameFrom) {
      if (!input.conflict || input.conflict === 'fail') return { ok: false, error: 'already_exists' } as const
    }
    const readme = composeKnowledgeReadme(input.body, { tags: input.tags, summary: input.summary })
    await atomicWriteFile(join(dir, KNOWLEDGE_README), readme)
    const sidecarPath = join(dir, KNOWLEDGE_SIDECAR)
    const existing = await readSidecar(dir)
    const sidecar: KnowledgeSidecar = {
      id: existing?.id ?? randomUUID(),
      createdAt: existing?.createdAt ?? Date.now(),
      source: input.source ?? existing?.source,
      copiedFrom: existing?.copiedFrom,
    }
    await atomicWriteFile(sidecarPath, `${JSON.stringify(sidecar, null, 2)}\n`)
    const meta = await scanEntry(root, folderName, false)
    if (!meta) return { ok: false, error: 'io_error' } as const
    meta.scope = input.scope
    return { ok: true, entry: meta } as const
  })
}

/** Create the library root itself (first-run "create at recommended location"). */
export async function ensureKnowledgeLibrary(input: {
  scope: KnowledgeScope
  projectRoot?: string
  /** For global+unconfigured: create here instead of the recommended path. */
  usePath?: string
  /** Remember usePath as the custom global dir. */
  rememberAsCustom?: boolean
}): Promise<KnowledgeOpError | { ok: true; root: string; source?: string }> {
  if (input.scope === 'project') {
    if (!input.projectRoot?.trim()) return { ok: false, error: 'missing_project_root' }
    const root = (await resolveKnowledgeRoot('project', input.projectRoot)) as { root: string }
    await mkdir(root.root, { recursive: true })
    return { ok: true, root: root.root }
  }
  const { configStore } = await import('./config-store')
  if (input.usePath) {
    const target = resolve(input.usePath)
    await mkdir(target, { recursive: true })
    if (input.rememberAsCustom) configStore.set('knowledgeGlobalDir', target)
    return { ok: true, root: target, source: input.rememberAsCustom ? 'custom' : 'default-sibling' }
  }
  const recommended = knowledgeGlobalRecommendedPath()
  await mkdir(recommended.path, { recursive: true })
  return { ok: true, root: recommended.path, source: recommended.source }
}

export async function setKnowledgeGlobalCustomDir(path: string | null): Promise<KnowledgeOpError | { ok: true }> {
  const { configStore } = await import('./config-store')
  if (!path) {
    configStore.set('knowledgeGlobalDir', null)
    return { ok: true }
  }
  const target = resolve(path)
  if (!(await statOptional(target))?.isDirectory()) return { ok: false, error: 'library_unavailable', message: `目录不存在：${target}` }
  configStore.set('knowledgeGlobalDir', target)
  return { ok: true }
}

export interface KnowledgeCopyInput {
  from: KnowledgeLocateInput & { scope: KnowledgeScope }
  toScope: KnowledgeScope
  toProjectRoot?: string
  /** Target folder name; defaults to the source folder name. */
  folderName?: string
  /** Explicitly include cargo files (default: README + sidecar only for project→global; everything for global→project). */
  includeFiles?: boolean
  conflict?: 'fail' | 'overwrite'
}

export type KnowledgeCopyResult = KnowledgeOpError | { ok: true; entry: KnowledgeEntryMeta; includedFiles: boolean }

/**
 * Copy an entry across libraries. Both copies stay independent; provenance is recorded in the
 * target sidecar. Cargo policy: global→project carries everything already curated in the entry;
 * project→global defaults to README (+sidecar rewrite) unless the user explicitly opts files in.
 */
export async function copyKnowledgeEntry(input: KnowledgeCopyInput): Promise<KnowledgeCopyResult> {
  const source = await locateEntry(input.from)
  if ('error' in source) return source
  const folderName = sanitizeFolderName(input.folderName ?? input.from.folderName)
  if (!folderName) return { ok: false, error: 'invalid_name' }
  const resolution = await resolveScopeRoot(input.toScope, input.toProjectRoot)
  if (!resolution.ok) return resolution
  const targetDir = entryDir(resolution.root, folderName, false)
  if (!isInsideDir(resolution.root, targetDir)) return { ok: false, error: 'outside_library' }

  return serializeWrite(targetDir, async () => {
    if ((await statOptional(targetDir))?.isDirectory()) {
      if (!input.conflict || input.conflict === 'fail') return { ok: false, error: 'already_exists' } as const
      await rm(targetDir, { recursive: true, force: true })
    }
    const includeFiles = input.includeFiles ?? input.toScope === 'project'
    await mkdir(dirname(targetDir), { recursive: true })
    if (includeFiles) {
      await cp(source.dir, targetDir, { recursive: true })
    } else {
      await mkdir(targetDir, { recursive: true })
      const readme = join(source.dir, KNOWLEDGE_README)
      if (!(await statOptional(readme))?.isFile()) {
        await rm(targetDir, { recursive: true, force: true })
        return { ok: false, error: 'readme_missing' } as const
      }
      await writeFile(join(targetDir, KNOWLEDGE_README), await readFile(readme))
    }
    const sourceMeta = await scanEntry(source.root, input.from.folderName, !!input.from.archived)
    const previous = await readSidecar(targetDir)
    const sidecar: KnowledgeSidecar = {
      id: randomUUID(),
      createdAt: Date.now(),
      copiedFrom: { scope: input.from.scope, folderName: input.from.folderName, versionHash: sourceMeta?.versionHash },
    }
    if (includeFiles && previous?.copiedFrom) {
      // fresh copy — provenance above wins, never merge stale sidecars
    }
    await atomicWriteFile(join(targetDir, KNOWLEDGE_SIDECAR), `${JSON.stringify(sidecar, null, 2)}\n`)
    const meta = await scanEntry(resolution.root, folderName, false)
    if (!meta) return { ok: false, error: 'io_error' } as const
    meta.scope = input.toScope
    return { ok: true, entry: meta, includedFiles: includeFiles } as const
  })
}

/** Move an entry into/out of the _archive container. */
export async function setKnowledgeEntryArchived(input: KnowledgeLocateInput & { archived: boolean }): Promise<KnowledgeOpError | { ok: true }> {
  const resolution = await resolveScopeRoot(input.scope, input.projectRoot)
  if (!resolution.ok) return resolution
  const from = entryDir(resolution.root, input.folderName, !input.archived)
  const to = entryDir(resolution.root, input.folderName, input.archived)
  return serializeWrite(to, async () => {
    if (!(await statOptional(from))?.isDirectory()) return { ok: false, error: 'entry_not_found' } as const
    if (await pathExists(to)) return { ok: false, error: 'already_exists' } as const
    await mkdir(dirname(to), { recursive: true })
    await rename(from, to)
    return { ok: true } as const
  })
}

/** Permanently delete an entry folder. UI confirms first; archive is the reversible default. */
export async function deleteKnowledgeEntry(input: KnowledgeLocateInput): Promise<KnowledgeOpError | { ok: true }> {
  const resolution = await resolveScopeRoot(input.scope, input.projectRoot)
  if (!resolution.ok) return resolution
  const dir = entryDir(resolution.root, input.folderName, !!input.archived)
  if (!isInsideDir(resolution.root, dir)) return { ok: false, error: 'outside_library' }
  if (!(await statOptional(dir))?.isDirectory()) return { ok: false, error: 'entry_not_found' }
  await rm(dir, { recursive: true, force: true })
  return { ok: true }
}

/**
 * Import content into a library. Two shapes:
 *  - markdownFile: a single .md file path → wrapped into a new entry folder as README.md
 *  - sourceDir: a folder → copied wholesale; when it has no README the caller gets readme_missing
 *    so the UI can open the description draft flow instead of guessing.
 */
export async function importKnowledgeEntry(input: {
  scope: KnowledgeScope
  projectRoot?: string
  markdownFile?: string
  sourceDir?: string
  folderName: string
  conflict?: 'fail' | 'overwrite'
}): Promise<KnowledgeSaveResult & { needsReadme?: boolean }> {
  const folderName = sanitizeFolderName(input.folderName)
  if (!folderName) return { ok: false, error: 'invalid_name' }
  const resolution = await resolveScopeRoot(input.scope, input.projectRoot)
  if (!resolution.ok) return resolution
  const targetDir = entryDir(resolution.root, folderName, false)
  if (!isInsideDir(resolution.root, targetDir)) return { ok: false, error: 'outside_library' }

  return serializeWrite(targetDir, async () => {
    if ((await statOptional(targetDir))?.isDirectory()) {
      if (!input.conflict || input.conflict === 'fail') return { ok: false, error: 'already_exists' } as const
      await rm(targetDir, { recursive: true, force: true })
    }
    if (input.markdownFile) {
      const content = await readFile(input.markdownFile).catch(() => null)
      if (content === null) return { ok: false, error: 'source_missing' } as const
      await atomicWriteFile(join(targetDir, KNOWLEDGE_README), content)
    } else if (input.sourceDir) {
      const source = resolve(input.sourceDir)
      if (!(await statOptional(source))?.isDirectory()) return { ok: false, error: 'source_missing' } as const
      await cp(source, targetDir, { recursive: true })
    } else {
      return { ok: false, error: 'source_missing' } as const
    }
    const sidecar: KnowledgeSidecar = { id: randomUUID(), createdAt: Date.now(), source: 'import' }
    await atomicWriteFile(join(targetDir, KNOWLEDGE_SIDECAR), `${JSON.stringify(sidecar, null, 2)}\n`)
    const meta = await scanEntry(resolution.root, folderName, false)
    if (!meta) return { ok: false, error: 'io_error' } as const
    meta.scope = input.scope
    return { ok: true, entry: meta, needsReadme: meta.readmeMissing } as const
  })
}

/** Copy the full entry folder (with cargo files) to a user-picked destination. */
export async function exportKnowledgeEntry(input: KnowledgeLocateInput & { destinationDir: string }): Promise<KnowledgeOpError | { ok: true; path: string }> {
  const located = await locateEntry(input)
  if ('error' in located) return located
  const targetBase = resolve(input.destinationDir)
  const target = join(targetBase, input.folderName)
  if (!(await statOptional(targetBase))?.isDirectory()) return { ok: false, error: 'source_missing', message: `目标目录不可用：${targetBase}` }
  if (await pathExists(target)) return { ok: false, error: 'already_exists', message: target }
  await cp(located.dir, target, { recursive: true })
  return { ok: true, path: target }
}

/** Entry folder list for the export preview — names only, never contents. */
export async function listKnowledgeEntryFiles(input: KnowledgeLocateInput): Promise<KnowledgeOpError | { ok: true; files: string[] }> {
  const located = await locateEntry(input)
  if ('error' in located) return located
  const files: string[] = []
  const walk = async (dir: string, prefix: string) => {
    for (const dirent of await readdir(dir, { withFileTypes: true })) {
      if (dirent.name.startsWith('.') && dirent.name !== KNOWLEDGE_SIDECAR) continue
      const relative = prefix ? `${prefix}/${dirent.name}` : dirent.name
      if (dirent.isDirectory()) await walk(join(dir, dirent.name), relative)
      else files.push(relative)
    }
  }
  try {
    await walk(located.dir, '')
  } catch {
    return { ok: false, error: 'io_error' }
  }
  return { ok: true, files: files.filter((name) => name !== KNOWLEDGE_SIDECAR) }
}

export function describeKnowledgeRoots(projectRoot?: string): Promise<KnowledgeListResult> {
  return listKnowledgeEntries({ projectRoot, scopes: ['project', 'global'] })
}
