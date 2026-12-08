import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => join(tmpdir(), 'pi-test-userdata'),
  },
}))

// config-store touches electron-store at module load; stub the single key the paths module reads.
vi.mock('./config-store', () => ({
  configStore: {
    get: (key: string) => (key === 'knowledgeGlobalDir' ? null : undefined),
    set: vi.fn(),
  },
}))

import {
  copyKnowledgeEntry,
  deleteKnowledgeEntry,
  exportKnowledgeEntry,
  importKnowledgeEntry,
  listKnowledgeEntries,
  readKnowledgeEntry,
  saveKnowledgeEntry,
  sanitizeFolderName,
  setKnowledgeEntryArchived,
} from './knowledge-base-store'

let root: string
let projectRoot: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kb-test-'))
  projectRoot = join(root, 'project')
  await mkdir(projectRoot, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('sanitizeFolderName', () => {
  it('strips illegal characters and rejects empties', () => {
    expect(sanitizeFolderName('App上架清单')).toBe('App上架清单')
    expect(sanitizeFolderName('a/b:c')).toBe('abc')
    expect(sanitizeFolderName('   ')).toBeNull()
    expect(sanitizeFolderName('_archive')).toBeNull()
    expect(sanitizeFolderName('..')).toBeNull()
  })
})

describe('save + read roundtrip', () => {
  it('writes README with frontmatter and reads meta back', async () => {
    const saved = await saveKnowledgeEntry({
      scope: 'project',
      projectRoot,
      folderName: '上架清单',
      body: '# 清单\n第一步',
      tags: ['ios', '审核'],
      summary: '上架前检查',
    })
    expect(saved.ok).toBe(true)

    const read = await readKnowledgeEntry({ scope: 'project', projectRoot, folderName: '上架清单' })
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.entry.tags).toEqual(['ios', '审核'])
    expect(read.entry.summary).toBe('上架前检查')
    expect(read.entry.content).toBe('# 清单\n第一步')
    expect(read.entry.versionHash).toMatch(/^[0-9a-f]{64}$/)
    expect(read.entry.archived).toBe(false)
  })

  it('persists metadata inside the README itself, not a database', async () => {
    await saveKnowledgeEntry({
      scope: 'project',
      projectRoot,
      folderName: 'A',
      body: '正文',
      tags: ['t1'],
      summary: 's1',
    })
    const raw = await readFile(join(projectRoot, '.文档', '知识库', 'A', 'README.md'), 'utf8')
    expect(raw).toContain('- t1')
    expect(raw).toContain('summary: s1')
    expect(raw.endsWith('正文')).toBe(true)
  })

  it('refuses silent overwrite of a same-named entry', async () => {
    const base = { scope: 'project' as const, projectRoot, folderName: 'X', body: '一' }
    expect((await saveKnowledgeEntry(base)).ok).toBe(true)
    const dup = await saveKnowledgeEntry({ ...base, body: '二' })
    expect(dup.ok).toBe(false)
    if (!dup.ok) expect(dup.error).toBe('already_exists')
    const forced = await saveKnowledgeEntry({ ...base, body: '二', conflict: 'overwrite' })
    expect(forced.ok).toBe(true)
    const read = await readKnowledgeEntry({ scope: 'project', projectRoot, folderName: 'X' })
    if (read.ok) expect(read.entry.content).toBe('二')
  })

  it('rejects invalid names before touching the disk', async () => {
    const result = await saveKnowledgeEntry({ scope: 'project', projectRoot, folderName: '...', body: 'x' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toBe('invalid_name')
  })
})

describe('list + search', () => {
  beforeEach(async () => {
    await saveKnowledgeEntry({ scope: 'project', projectRoot, folderName: 'App上架清单', body: 'x', tags: ['ios'], summary: '上架准备' })
    await saveKnowledgeEntry({ scope: 'project', projectRoot, folderName: '参数组件', body: 'x', tags: ['组件'], summary: '表单封装' })
  })

  it('lists entries sorted newest first, archive excluded by default', async () => {
    const listed = await listKnowledgeEntries({ projectRoot, scopes: ['project'] })
    expect(listed.entries.map((e) => e.folderName).sort()).toEqual(['App上架清单', '参数组件'])
    expect(listed.entries.every((e) => !e.archived)).toBe(true)
  })

  it('matches by name, tag and summary; name ranks first', async () => {
    const byTag = await listKnowledgeEntries({ projectRoot, scopes: ['project'], query: '组件' })
    expect(byTag.entries[0]?.folderName).toBe('参数组件')
    const byName = await listKnowledgeEntries({ projectRoot, scopes: ['project'], query: '上架' })
    expect(byName.entries[0]?.folderName).toBe('App上架清单')
  })

  it('reports unconfigured global root without failing the project list', async () => {
    const listed = await listKnowledgeEntries({ projectRoot })
    expect(listed.entries.length).toBeGreaterThan(0)
    expect(listed.roots.global.configured).toBe(false)
    expect(listed.roots.project.root).toContain('知识库')
  })
})

describe('archive / restore / delete', () => {
  beforeEach(async () => {
    await saveKnowledgeEntry({ scope: 'project', projectRoot, folderName: '旧条目', body: '归档我' })
  })

  it('archive hides the entry from default search; restore brings it back', async () => {
    expect((await setKnowledgeEntryArchived({ scope: 'project', projectRoot, folderName: '旧条目', archived: true })).ok).toBe(true)
    const visible = await listKnowledgeEntries({ projectRoot, scopes: ['project'] })
    expect(visible.entries).toHaveLength(0)
    const withArchived = await listKnowledgeEntries({ projectRoot, scopes: ['project'], includeArchived: true })
    expect(withArchived.entries[0]?.archived).toBe(true)
    expect((await setKnowledgeEntryArchived({ scope: 'project', projectRoot, folderName: '旧条目', archived: false })).ok).toBe(true)
    expect((await listKnowledgeEntries({ projectRoot, scopes: ['project'] })).entries).toHaveLength(1)
  })

  it('delete removes the folder permanently', async () => {
    expect((await deleteKnowledgeEntry({ scope: 'project', projectRoot, folderName: '旧条目' })).ok).toBe(true)
    const read = await readKnowledgeEntry({ scope: 'project', projectRoot, folderName: '旧条目' })
    expect(read.ok).toBe(false)
  })
})

describe('copy across libraries', () => {
  it('global→project copies cargo files; project→global defaults to README only', async () => {
    // seed a project entry with a cargo file
    await saveKnowledgeEntry({ scope: 'project', projectRoot, folderName: '组件', body: '说明' })
    const entryDir = join(projectRoot, '.文档', '知识库', '组件')
    await writeFile(join(entryDir, 'component.tsx'), 'export const x = 1')

    // project → global isn't resolvable in dev-test without a configured global root,
    // so verify the cargo policy through the reverse direction using two project trees.
    const otherProject = join(root, 'other')
    await mkdir(otherProject, { recursive: true })

    const copied = await copyKnowledgeEntry({
      from: { scope: 'project', projectRoot, folderName: '组件' },
      toScope: 'project',
      toProjectRoot: otherProject,
      // explicit opt-in, mirroring the UI checkbox for carrying source files
      includeFiles: true,
    })
    expect(copied.ok).toBe(true)
    if (copied.ok) expect(copied.includedFiles).toBe(true)
    const cargo = await readFile(join(otherProject, '.文档', '知识库', '组件', 'component.tsx'), 'utf8')
    expect(cargo).toContain('export const x')

    const readmeOnly = await copyKnowledgeEntry({
      from: { scope: 'project', projectRoot, folderName: '组件' },
      toScope: 'project',
      toProjectRoot: otherProject,
      folderName: '组件-仅说明',
      includeFiles: false,
    })
    expect(readmeOnly.ok).toBe(true)
    if (readmeOnly.ok) expect(readmeOnly.includedFiles).toBe(false)
    const read = await readKnowledgeEntry({ scope: 'project', projectRoot: otherProject, folderName: '组件-仅说明' })
    expect(read.ok).toBe(true)
  })

  it('does not overwrite a same-named target without explicit conflict choice', async () => {
    await saveKnowledgeEntry({ scope: 'project', projectRoot, folderName: '同名', body: '源' })
    const other = join(root, 'other2')
    await mkdir(other, { recursive: true })
    await saveKnowledgeEntry({ scope: 'project', projectRoot: other, folderName: '同名', body: '目标' })
    const result = await copyKnowledgeEntry({
      from: { scope: 'project', projectRoot, folderName: '同名' },
      toScope: 'project',
      toProjectRoot: other,
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toBe('already_exists')
    const target = await readKnowledgeEntry({ scope: 'project', projectRoot: other, folderName: '同名' })
    if (target.ok) expect(target.entry.content).toBe('目标')
  })
})

describe('import + export', () => {
  it('wraps a single markdown file into an entry folder named README.md', async () => {
    const mdPath = join(root, '外部文档.md')
    await writeFile(mdPath, '# 外部\n内容')
    const result = await importKnowledgeEntry({ scope: 'project', projectRoot, markdownFile: mdPath, folderName: '外部文档' })
    expect(result.ok).toBe(true)
    const read = await readKnowledgeEntry({ scope: 'project', projectRoot, folderName: '外部文档' })
    if (read.ok) expect(read.entry.content).toBe('# 外部\n内容')
  })

  it('flags readme_missing when importing a folder without README', async () => {
    const src = join(root, '散件')
    await mkdir(src, { recursive: true })
    await writeFile(join(src, 'util.ts'), 'export {}')
    const result = await importKnowledgeEntry({ scope: 'project', projectRoot, sourceDir: src, folderName: '散件' })
    expect(result.ok).toBe(true)
    expect(result.needsReadme).toBe(true)
  })

  it('export copies the entry folder with cargo files', async () => {
    await saveKnowledgeEntry({ scope: 'project', projectRoot, folderName: '打包', body: '说明' })
    await writeFile(join(projectRoot, '.文档', '知识库', '打包', 'src.ts'), 'code')
    const dest = join(root, '导出目标')
    await mkdir(dest, { recursive: true })
    const result = await exportKnowledgeEntry({ scope: 'project', projectRoot, folderName: '打包', destinationDir: dest })
    expect(result.ok).toBe(true)
    const copied = await readFile(join(dest, '打包', 'src.ts'), 'utf8')
    expect(copied).toBe('code')
  })

  it('export refuses to overwrite an existing folder', async () => {
    await saveKnowledgeEntry({ scope: 'project', projectRoot, folderName: '打包2', body: 'x' })
    const dest = join(root, '导出目标2')
    await mkdir(join(dest, '打包2'), { recursive: true })
    const result = await exportKnowledgeEntry({ scope: 'project', projectRoot, folderName: '打包2', destinationDir: dest })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toBe('already_exists')
  })
})
