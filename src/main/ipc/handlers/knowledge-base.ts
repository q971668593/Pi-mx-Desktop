// Knowledge base IPC handlers — thin validation layer over knowledge-base-store.
// Business failures are returned as { ok:false, error } so the UI can render them in place;
// only malformed requests throw (via schema validation).

import { shell } from 'electron'
import { registerHandlerWithSchema } from '../registry'
import {
  knowledgeArchiveSchema,
  knowledgeCopySchema,
  knowledgeDeleteSchema,
  knowledgeEnsureLibrarySchema,
  knowledgeExportSchema,
  knowledgeFilesSchema,
  knowledgeImportSchema,
  knowledgeListSchema,
  knowledgeOpenInExplorerSchema,
  knowledgeReadSchema,
  knowledgeSaveSchema,
  knowledgeSetGlobalDirSchema,
} from '../schemas'
import {
  copyKnowledgeEntry,
  deleteKnowledgeEntry,
  ensureKnowledgeLibrary,
  exportKnowledgeEntry,
  importKnowledgeEntry,
  listKnowledgeEntries,
  listKnowledgeEntryFiles,
  readKnowledgeEntry,
  resolveKnowledgeEntryDir,
  saveKnowledgeEntry,
  setKnowledgeEntryArchived,
  setKnowledgeGlobalCustomDir,
  type KnowledgeLocateInput,
} from '../../knowledge-base-store'
import type { KnowledgeScope } from '@shared/knowledge-base'

const invalid = (field: string) => ({ ok: false as const, error: 'invalid_request' as const, message: `missing ${field}` })

function requireLocate(req: {
  scope?: KnowledgeScope
  projectRoot?: string
  folderName?: string
  archived?: boolean
}): KnowledgeLocateInput | ReturnType<typeof invalid> {
  if (!req.scope) return invalid('scope')
  if (!req.folderName?.trim()) return invalid('folderName')
  return { scope: req.scope, projectRoot: req.projectRoot, folderName: req.folderName, archived: req.archived }
}

export function registerKnowledgeBaseHandlers(): void {
  registerHandlerWithSchema('ipc:knowledge.list', knowledgeListSchema, async (req) => {
    return listKnowledgeEntries({
      projectRoot: req.projectRoot,
      query: req.query,
      includeArchived: req.includeArchived,
      scopes: req.scopes,
    })
  })

  registerHandlerWithSchema('ipc:knowledge.read', knowledgeReadSchema, async (req) => {
    const locate = requireLocate(req)
    if ('error' in locate) return locate
    return readKnowledgeEntry(locate)
  })

  registerHandlerWithSchema('ipc:knowledge.save', knowledgeSaveSchema, async (req) => {
    if (!req.scope) return invalid('scope')
    if (!req.folderName?.trim()) return invalid('folderName')
    if (typeof req.body !== 'string') return invalid('body')
    return saveKnowledgeEntry({
      scope: req.scope,
      projectRoot: req.projectRoot,
      folderName: req.folderName,
      body: req.body,
      tags: req.tags,
      summary: req.summary,
      conflict: req.conflict,
      renameFrom: req.renameFrom,
      source: req.source,
    })
  })

  registerHandlerWithSchema('ipc:knowledge.copy', knowledgeCopySchema, async (req) => {
    if (!req.from) return invalid('from')
    if (!req.toScope) return invalid('toScope')
    return copyKnowledgeEntry({
      from: req.from,
      toScope: req.toScope,
      toProjectRoot: req.toProjectRoot,
      folderName: req.folderName,
      includeFiles: req.includeFiles,
      conflict: req.conflict,
    })
  })

  registerHandlerWithSchema('ipc:knowledge.archive', knowledgeArchiveSchema, async (req) => {
    const locate = requireLocate(req)
    if ('error' in locate) return locate
    return setKnowledgeEntryArchived({ ...locate, archived: req.archived !== false })
  })

  registerHandlerWithSchema('ipc:knowledge.delete', knowledgeDeleteSchema, async (req) => {
    const locate = requireLocate(req)
    if ('error' in locate) return locate
    return deleteKnowledgeEntry(locate)
  })

  registerHandlerWithSchema('ipc:knowledge.import', knowledgeImportSchema, async (req) => {
    if (!req.scope) return invalid('scope')
    if (!req.folderName?.trim()) return invalid('folderName')
    if (!req.markdownFile && !req.sourceDir) return invalid('markdownFile|sourceDir')
    return importKnowledgeEntry({
      scope: req.scope,
      projectRoot: req.projectRoot,
      markdownFile: req.markdownFile,
      sourceDir: req.sourceDir,
      folderName: req.folderName,
      conflict: req.conflict,
    })
  })

  registerHandlerWithSchema('ipc:knowledge.export', knowledgeExportSchema, async (req) => {
    const locate = requireLocate(req)
    if ('error' in locate) return locate
    if (!req.destinationDir?.trim()) return invalid('destinationDir')
    return exportKnowledgeEntry({ ...locate, destinationDir: req.destinationDir })
  })

  registerHandlerWithSchema('ipc:knowledge.files', knowledgeFilesSchema, async (req) => {
    const locate = requireLocate(req)
    if ('error' in locate) return locate
    return listKnowledgeEntryFiles(locate)
  })

  registerHandlerWithSchema('ipc:knowledge.ensureLibrary', knowledgeEnsureLibrarySchema, async (req) => {
    if (!req.scope) return invalid('scope')
    try {
      return await ensureKnowledgeLibrary({
        scope: req.scope,
        projectRoot: req.projectRoot,
        usePath: req.usePath,
        rememberAsCustom: req.rememberAsCustom,
      })
    } catch (error) {
      return { ok: false as const, error: 'io_error' as const, message: error instanceof Error ? error.message : String(error) }
    }
  })

  registerHandlerWithSchema('ipc:knowledge.setGlobalDir', knowledgeSetGlobalDirSchema, async (req) => {
    return setKnowledgeGlobalCustomDir(req.path ?? null)
  })

  registerHandlerWithSchema('ipc:knowledge.openInExplorer', knowledgeOpenInExplorerSchema, async (req) => {
    const locate = requireLocate(req)
    if ('error' in locate) return locate
    const resolved = await resolveKnowledgeEntryDir(locate)
    if ('error' in resolved) return resolved
    const failure = await shell.openPath(resolved.dir)
    return failure ? { ok: false as const, error: 'io_error' as const, message: failure } : { ok: true as const }
  })
}
