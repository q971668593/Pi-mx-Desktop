/** 右侧栏 Tab：核心栏目 + 适配器声明的 sidePanel（合并后用于 Tab / 设置开关） */

export const CORE_RIGHT_PANEL_IDS = ['files', 'git', 'team', 'terminal', 'browser', 'canvas', 'run', 'review', 'context', 'tree', 'worktrees', 'github', 'knowledge'] as const

export type CoreRightPanelId = (typeof CORE_RIGHT_PANEL_IDS)[number]

/** @deprecated 使用合并目录后的 panel id（含 adapter:xxx） */
export const RIGHT_PANEL_IDS = CORE_RIGHT_PANEL_IDS
export type RightPanelId = CoreRightPanelId | string

export interface RightPanelCatalogItem {
  id: string
  labelKey?: string
  fallbackLabel: string
  description: string
  descriptionKey?: string
  /** lucide 图标名；适配器栏目必填 */
  icon?: string
  source: 'core' | 'adapter'
  adapterId?: string
  /** 渲染器键，见 renderer side-panel-registry */
  panelComponent?: string
}

export const CORE_RIGHT_PANEL_CATALOG: RightPanelCatalogItem[] = [
  { id: 'files', labelKey: 'panel.files', fallbackLabel: 'Files', description: 'Workspace file preview & explorer', descriptionKey: 'panel.filesDesc', icon: 'FolderTree', source: 'core' },
  { id: 'git', labelKey: 'panel.git', fallbackLabel: 'Git', description: 'Branches, history, commits and sync', descriptionKey: 'panel.gitDesc', icon: 'GitCommitHorizontal', source: 'core' },
  { id: 'team', labelKey: 'panel.team', fallbackLabel: 'Team', description: 'Work team board: roles, lanes, dispatch', descriptionKey: 'panel.teamDesc', icon: 'Users', source: 'core' },
  { id: 'terminal', labelKey: 'panel.terminal', fallbackLabel: 'Terminal', description: 'Project terminals and one-click tasks', descriptionKey: 'panel.terminalDesc', icon: 'Terminal', source: 'core' },
  { id: 'browser', labelKey: 'panel.browser', fallbackLabel: 'Browser', description: 'Built-in browser (experimental)', descriptionKey: 'panel.browserDesc', icon: 'Globe', source: 'core' },
  // canvas：AI 画布（上游 0.8.x 移植）。默认关闭，输入框「工具」开启 canvas 能力后
  // 由画布自己在 focusRightPanel 时就地启用；用户也可在设置里常驻打开。
  { id: 'canvas', labelKey: 'panel.canvas', fallbackLabel: 'Canvas', description: 'AI canvas: sandboxed previews, charts, media, delegation trees, device streams & spatial boards', descriptionKey: 'panel.canvasDesc', icon: 'Layers', source: 'core' },
  { id: 'run', labelKey: 'panel.run', fallbackLabel: 'Run', description: 'Current turn status & usage', descriptionKey: 'panel.runDesc', icon: 'Activity', source: 'core' },
  { id: 'review', labelKey: 'panel.review', fallbackLabel: 'Review', description: 'Git changes & diff (read-only)', descriptionKey: 'panel.reviewDesc', icon: 'GitBranch', source: 'core' },
  { id: 'context', labelKey: 'panel.context', fallbackLabel: 'Context', description: 'Session context preview', descriptionKey: 'panel.contextDesc', icon: 'FileSearch', source: 'core' },
  { id: 'tree', labelKey: 'panel.tree', fallbackLabel: 'Tree', description: 'Session tree / rewind (like /tree)', descriptionKey: 'panel.treeDesc', icon: 'ListTree', source: 'core' },
  { id: 'worktrees', labelKey: 'panel.worktrees', fallbackLabel: 'Worktrees', description: 'Git worktrees: create, launch isolated tasks, manage branches', descriptionKey: 'panel.worktreesDesc', icon: 'GitBranch', source: 'core' },
  { id: 'github', labelKey: 'panel.github', fallbackLabel: 'GitHub', description: 'GitHub account, pull requests and issues', descriptionKey: 'panel.githubDesc', icon: 'Globe', source: 'core' },
  { id: 'knowledge', labelKey: 'panel.knowledge', fallbackLabel: 'Knowledge', description: 'Project & global knowledge base: specs, plans and components', descriptionKey: 'panel.knowledgeDesc', icon: 'BookOpen', source: 'core' },
]

/** @deprecated */
export const RIGHT_PANEL_CATALOG = CORE_RIGHT_PANEL_CATALOG

export type RightPanelPrefs = Record<string, boolean>

/** Default layout: Files, Git, Terminal, Browser and Run on; the analysis panels stay hidden. */
export function defaultCoreRightPanelPrefs(): RightPanelPrefs {
  return {
    files: true,
    git: true,
    team: true,
    terminal: true,
    browser: true,
    canvas: false,
    run: true,
    review: false,
    context: false,
    tree: false,
    knowledge: true,
  }
}

/** @deprecated */
export function defaultRightPanelPrefs(): RightPanelPrefs {
  return defaultCoreRightPanelPrefs()
}

export interface AdapterSidePanelMeta {
  adapterId: string
  panelId: string
  label: string
  description?: string
  icon?: string
  panelComponent: string
  defaultEnabled?: boolean
}

/** 核心目录 + 适配器 sidePanel 声明（同 id 时适配器可覆盖文案，不重复插入） */
export function mergeRightPanelCatalog(adapterPanels: AdapterSidePanelMeta[]): RightPanelCatalogItem[] {
  const byId = new Map<string, RightPanelCatalogItem>()
  for (const c of CORE_RIGHT_PANEL_CATALOG) byId.set(c.id, { ...c })

  for (const a of adapterPanels) {
    const existing = byId.get(a.panelId)
    if (existing) {
      byId.set(a.panelId, {
        ...existing,
        fallbackLabel: a.label || existing.fallbackLabel,
        description: a.description || existing.description,
        icon: a.icon || existing.icon,
        panelComponent: a.panelComponent || existing.panelComponent,
        adapterId: a.adapterId,
      })
      continue
    }
    byId.set(a.panelId, {
      id: a.panelId,
      fallbackLabel: a.label,
      description: a.description || '',
      icon: a.icon || 'PanelRight',
      source: 'adapter',
      adapterId: a.adapterId,
      panelComponent: a.panelComponent,
    })
  }

  const core = CORE_RIGHT_PANEL_CATALOG.map((c) => byId.get(c.id)!)
  const extra = adapterPanels
    .map((a) => a.panelId)
    .filter((id) => !CORE_RIGHT_PANEL_IDS.includes(id as CoreRightPanelId))
    .map((id) => byId.get(id)!)
    .filter(Boolean)
  return [...core, ...extra]
}

export function catalogPanelIds(catalog: RightPanelCatalogItem[]): string[] {
  return catalog.map((c) => c.id)
}

/** 与 catalog 对齐的 Tab 顺序；未知 id 追加在末尾 */
export function normalizeRightPanelOrder(raw: unknown, catalog: RightPanelCatalogItem[]): string[] {
  const ids = catalogPanelIds(catalog)
  const known = new Set(ids)
  const out: string[] = []
  if (Array.isArray(raw)) {
    for (const x of raw) {
      if (typeof x === 'string' && known.has(x) && !out.includes(x)) out.push(x)
    }
  }
  for (const id of ids) {
    if (out.includes(id)) continue
    // 新核心栏目（如 team）按 catalog 位置插入，而不是永远甩到末尾：
    // 老用户保存过顺序时，新入口也应该出现在它语义上的邻居旁边。
    const target = ids.indexOf(id)
    let insertAt = out.length
    for (let i = 0; i < out.length; i++) {
      if (ids.indexOf(out[i]) > target) {
        insertAt = i
        break
      }
    }
    out.splice(insertAt, 0, id)
  }
  return out
}

export function reorderPanelIds(order: string[], fromId: string, toIndex: number): string[] {
  const from = order.indexOf(fromId)
  if (from < 0) return order
  const next = order.filter((id) => id !== fromId)
  const clamped = Math.max(0, Math.min(toIndex, next.length))
  next.splice(clamped, 0, fromId)
  return next
}

export function defaultRightPanelPrefsForCatalog(catalog: RightPanelCatalogItem[], adapterPanels: AdapterSidePanelMeta[]): RightPanelPrefs {
  const prefs = defaultCoreRightPanelPrefs()
  for (const a of adapterPanels) {
    if (CORE_RIGHT_PANEL_IDS.includes(a.panelId as CoreRightPanelId)) continue
    prefs[a.panelId] = a.defaultEnabled !== false
  }
  return prefs
}

export function normalizeRightPanelPrefs(raw: unknown, catalog: RightPanelCatalogItem[]): RightPanelPrefs {
  const ids = catalogPanelIds(catalog)
  const coreDefaults = defaultCoreRightPanelPrefs()
  const defaults: RightPanelPrefs = {}
  for (const id of ids) {
    if (CORE_RIGHT_PANEL_IDS.includes(id as CoreRightPanelId)) {
      defaults[id] = coreDefaults[id] ?? false
    } else {
      defaults[id] = true
    }
  }

  if (!raw || typeof raw !== 'object') return defaults
  const o = raw as Record<string, unknown>
  const out = { ...defaults }
  for (const id of ids) {
    if (typeof o[id] === 'boolean') out[id] = o[id]
    // 迁移：旧核心 trellis 开关 → 适配器栏目 adapter:trellis
    if (id === 'adapter:trellis' && typeof o.trellis === 'boolean' && typeof o[id] !== 'boolean') {
      out[id] = o.trellis
    }
  }
  const anyOn = ids.some((id) => out[id])
  if (!anyOn) {
    // Keep at least files + run so the rail is never empty.
    out.files = true
    out.run = true
  }
  if (ids.includes('terminal') && typeof o.terminal !== 'boolean') out.terminal = true
  if (ids.includes('git') && typeof o.git !== 'boolean') out.git = true
  return out
}

export function firstEnabledPanel(
  prefs: RightPanelPrefs,
  catalog: RightPanelCatalogItem[],
  order?: string[],
): string {
  const seq = order?.length ? normalizeRightPanelOrder(order, catalog) : catalogPanelIds(catalog)
  const id = seq.find((pid) => prefs[pid])
  return id ?? 'files'
}

export function coerceActivePanel(
  active: string,
  prefs: RightPanelPrefs,
  catalog: RightPanelCatalogItem[],
  order?: string[],
): string {
  const ids = new Set(catalogPanelIds(catalog))
  const a = active === 'trellis' && ids.has('adapter:trellis') ? 'adapter:trellis' : active
  if (ids.has(a) && prefs[a]) return a
  return firstEnabledPanel(prefs, catalog, order)
}
