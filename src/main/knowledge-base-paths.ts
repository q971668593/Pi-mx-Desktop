// Knowledge base library root resolution.
//
// Global library, per product spec (方案 §4):
//   1. user-chosen custom dir (configStore.knowledgeGlobalDir) wins when set;
//   2. default = sibling of the install directory, i.e. <dir above the app dir>/knowledge-base —
//      deliberately NOT inside the install dir so reinstalling doesn't wipe it, and NOT userData
//      so it doesn't land on the C: drive silently;
//   3. dev runs never derive a real data location from node_modules/electron — they use an
//      isolated dir inside userData instead.
// A missing or unreachable root is reported, never silently redirected elsewhere.

import { app } from 'electron'
import { dirname, join, resolve, sep } from 'node:path'
import { stat } from 'node:fs/promises'
import { KNOWLEDGE_PROJECT_DIR, type KnowledgeScope } from '@shared/knowledge-base'
import { configStore } from './config-store'

export type KnowledgeGlobalResolution =
  | { kind: 'ready'; path: string; source: 'custom' | 'default-sibling' | 'default-dev' }
  | { kind: 'not-configured'; recommendedPath: string; source: 'default-sibling' | 'default-dev' }
  | { kind: 'invalid'; message: string }

export function knowledgeGlobalRecommendedPath(): { path: string; source: 'default-sibling' | 'default-dev' } {
  if (!app.isPackaged) {
    // Dev: never derive from the electron binary inside node_modules.
    return { path: join(app.getPath('userData'), 'knowledge-base'), source: 'default-dev' }
  }
  const installDir = dirname(process.execPath)
  return { path: join(dirname(installDir), 'knowledge-base'), source: 'default-sibling' }
}

async function dirExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/**
 * Resolve the global library root. `forWrite` decides whether a missing directory is a hard
 * "not configured" answer (browse/search) or a candidate that may be created on first write.
 */
export async function resolveKnowledgeGlobalRoot(): Promise<KnowledgeGlobalResolution> {
  const custom = configStore.get('knowledgeGlobalDir')?.trim()
  if (custom) {
    if (!(await dirExists(custom))) {
      return { kind: 'invalid', message: `自定义目录不可用：${custom}` }
    }
    return { kind: 'ready', path: resolve(custom), source: 'custom' }
  }
  const recommended = knowledgeGlobalRecommendedPath()
  if (await dirExists(recommended.path)) {
    return { kind: 'ready', path: recommended.path, source: recommended.source }
  }
  return { kind: 'not-configured', recommendedPath: recommended.path, source: recommended.source }
}

export interface KnowledgeProjectRootResolution {
  root: string
  error?: string
}

/** Project library lives inside the workspace: <projectRoot>/.文档/知识库. */
export function knowledgeProjectRoot(projectRoot: string): string {
  return join(projectRoot, ...KNOWLEDGE_PROJECT_DIR.split('/'))
}

/**
 * Resolve the root for a scope. projectRoot is required for scope=project and must stay inside
 * the workspace the caller claims — the renderer passes the workspace root it already trusts.
 */
export async function resolveKnowledgeRoot(
  scope: KnowledgeScope,
  projectRoot?: string,
): Promise<{ root: string } | { error: KnowledgeGlobalResolution | string }> {
  if (scope === 'project') {
    if (!projectRoot?.trim()) return { error: 'missing_project_root' }
    return { root: knowledgeProjectRoot(projectRoot.trim()) }
  }
  const resolution = await resolveKnowledgeGlobalRoot()
  if (resolution.kind === 'ready') return { root: resolution.path }
  return { error: resolution }
}

/** Windows/macOS can be case-insensitive; compare resolved paths loosely for the write-scope guard. */
export function isInsideDir(parent: string, child: string): boolean {
  const normalize = (value: string) => resolve(value).replace(/[/\\]+$/, '').toLowerCase()
  const parentNorm = normalize(parent)
  const childNorm = normalize(child)
  return childNorm === parentNorm || childNorm.startsWith(parentNorm + sep)
}
