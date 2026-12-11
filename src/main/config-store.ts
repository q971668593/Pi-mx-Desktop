import Store from 'electron-store'
import { DEFAULT_ALERT_SOUND_PRESET, DEFAULT_ALERT_SOUND_VOLUME, type AlertSoundPreset } from '@shared/alert-sound'
import { DEFAULT_IMAGE_GEN_CONFIG } from '@shared/image-gen'
import type { BackgroundSettings } from '@shared/background'
import type { CustomCssOverride, CustomTheme } from '@shared/custom-theme'
import { DEFAULT_ICON_THEME, type IconTheme } from '@shared/icon-theme'
import { DEFAULT_PROMPT_POLISH_CONFIG, type PromptPolishConfig } from '@shared/prompt-polish-types'
import { DEFAULT_TIMELINE_MAX_AUTO_EXPANDED_TOOLS, DEFAULT_TIMELINE_VISIBLE_TURNS } from '@shared/timeline-settings'
import { projectDisplayNameKey, uniqueWorkspacePaths, workspacePathsEqual } from '@shared/workspace-path'
import { bindSecretStoreBacking } from './secret-store'
import { nextRecentProjects } from './recent-projects'
import { defaultAppLanguage } from './default-language'

export type PromptInjectScope = 'global' | 'project'

/** 个人版：把用户自己写的提示词段写进 APPEND_SYSTEM.md（带标记块，可还原） */
export interface PromptInjectConfig {
  enabled: boolean
  text: string
  scope: PromptInjectScope
}

export interface StoreSchema {
  recentProjects: string[]
  /** 侧栏项目列表固定顺序（不随打开而置顶）；false = 最近使用排序（默认） */
  recentProjectsFixedOrder: boolean
  currentProject: string | null
  windowBounds: { width: number; height: number; x?: number; y?: number } | null
  theme: 'light' | 'dark' | 'system'
  iconTheme: IconTheme
  /** 自定义主题（浅/深各一槽，槽位缺省 = 未定制）；null = 完全未定制 */
  customTheme: CustomTheme | null
  /** 结构化主题之后的自由 CSS 覆盖层 */
  customCssOverride: CustomCssOverride
  /** Background image(s) behind the window; files live in <userData>/backgrounds/ */
  background: BackgroundSettings
  panelWidths: { sidebar: number; right: number } | null
  extensionOverrides: Record<string, boolean>
  /** Skill 启用：key 为 skillStorageKey，false=禁用，缺省=启用 */
  skillOverrides: Record<string, boolean>
  /** Desktop-only skill alias/icon, keyed by skillCatalogKey */
  skillPresentation: Record<string, { alias?: string; icon?: string }>
  extensionConfigs: Record<string, Record<string, unknown>>
  /** 右侧栏 Tab 显示开关 */
  rightPanelPrefs: Record<string, boolean>
  /** 右侧栏 Tab 顺序（panel id 列表） */
  rightPanelOrder: string[]
  /** 知识库全局库自定义目录；null = 未设置（用默认：跟随安装位置/开发环境 userData） */
  knowledgeGlobalDir: string | null
  /** 侧栏对话名跟随最新一条用户消息 */
  sessionTitleFollowsLatest: boolean
  /** 个人版提示词注入：写入 APPEND_SYSTEM.md 的标记块 */
  promptInject: PromptInjectConfig
  /** Context-aware prompt polish preferences (stateless rewrite model, style, context toggle). */
  promptPolish: PromptPolishConfig
  /** 界面语言（设置保存后写入） */
  language: 'zh' | 'en'
  /** 启动时打开上次项目 */
  autoOpenLastProject: boolean
  /** 启动时检查 GitHub Releases 是否有新版本 */
  autoCheckRegistryUpdates: boolean
  /** Python setup prompt is shown once; Python remains optional for the desktop app. */
  pythonSetupPromptHandled: boolean
  /** 内置上下文压缩扩展（billion-context，随安装包携带）：默认开，关掉后新会话不再加载 */
  builtinBillionContext: boolean
  /** 检查更新时包含预发布 */
  includePrereleaseUpdates: boolean
  /** 上次自动更新检查时间戳（毫秒）；0 = 从未检查。用于避免每次启动都打 GitHub */
  lastUpdateCheckAt: number
  /** 用户选择「忽略本版本」的 semver（无 v 前缀）；空字符串 = 未忽略 */
  ignoredUpdateVersion: string
  /** 全局：用户提醒是否播放提示音 */
  alertSoundEnabled: boolean
  /** 提示音预设（设置里可选，见 @shared/alert-sound） */
  alertSoundPreset: AlertSoundPreset
  /** 提示音音量百分比：0 = 静音，100 = 设计音量，200 = 加倍（吵的房间） */
  alertSoundVolume: number
  /** 全局：用户提醒是否使用系统通知 */
  alertNotificationEnabled: boolean
  /** 扩展弹窗需用户作答时提醒 */
  alertOnExtensionUi: boolean
  /** Agent 一轮结束（空闲）时提醒 */
  alertOnRunIdle: boolean
  /** 后台会话（非前台）run 结束时也提醒 */
  alertOnBackgroundRunIdle: boolean
  /**
   * 通知默认值一次性迁移标记（v2）：老版本里这两项默认是「关后台提醒 / 仅未聚焦时打扰」，
   * 用户从没动过也会被存成旧默认。迁移只跑一次，之后用户自己的选择不再被覆盖。
   */
  notificationDefaultsMigratedV2?: boolean
  /** Agent 失败时提醒 */
  alertOnRunFailed: boolean
  /** AI 操作本机屏幕时，屏幕四周显示蓝色呼吸光 */
  aiActivityGlowEnabled: boolean
  completionNotificationTimeoutSeconds: number
  completionNotificationPreview: 'response' | 'fixed'
  completionNotificationOnlyWhenUnfocused: boolean
  completionNotificationDndUntil: number | null
  completionNotificationDelivery: 'auto' | 'custom' | 'system'
  /** 同时保留的会话/工作区 worker 进程上限 */
  maxSessionWorkers: number
  /** 空闲 worker 回收时间（分钟）；0 = 不因超时回收 */
  sessionWorkerIdleTimeoutMinutes: number
  /** 时间线当前 run 内同时自动展开的工具详情数量上限 */
  timelineMaxAutoExpandedTools: number
  timelineVisibleTurns: number
  /** 侧栏会话显示名，键为规范化后的 sessionFile 绝对路径 */
  sessionDisplayNames: Record<string, string>
  /** 侧栏项目/目录自定义显示名，键为 projectDisplayNameKey(path, isRepositoryGroup) */
  projectDisplayNames: Record<string, string>
  /** 被「隐藏项目」收起来的 Git worktree 路径（真移除不进这里，见 removeRecentProject） */
  hiddenWorktrees: string[]
  /** 首次启动运行环境引导：done + 用户选的内置/全局 */
  runtimeOnboarding?: { done: boolean; mode: 'builtin' | 'global' | null }
  /** Agent 运行时：host = Windows 宿主，wsl = 在 WSL 发行版内运行 */
  agentRuntime: { mode: 'host' | 'wsl'; distro: string | null }
  /** Built-in browser: address-bar search engine. */
  browserSearchEngine: import('@shared/browser-types').BrowserSearchEngine
  browserDownloader: import('@shared/browser-types').BrowserDownloader
  browserAria2Path: string
  /** DevTools protocol for agent tabs (frames, dialogs, network bodies…); 'off' if a site minds. */
  browserAgentCdp: 'auto' | 'off'
  /** Bridge to the user's own Chrome (pi extension over a local WebSocket). */
  browserChromeBridge: { enabled: boolean; port: number; token: string }
  browserDownloadConnections: number
  /** Composer Tools menu: capabilities switched on per session file (absent = the default, built-in browser on). */
  teamDefaultModel?: string
  teamMaxConcurrency?: number
  teamAutoReview?: boolean
  sessionCapabilities: Record<string, import('@shared/capabilities').CapabilityId[]>
  /** 全局默认能力开关：新会话（从未动过开关的）按这里的默认值启动。缺省用 DEFAULT_CAPABILITIES。 */
  capabilityDefaults: Partial<Record<import('@shared/capabilities').CapabilityId, boolean>>
  /** 内置生图：订阅（~/.codex/auth.json）或自定义中转；off = 继续走 MCP。 */
  imageGen: import('@shared/image-gen').ImageGenConfig
  /** 内置网络搜索：开关、免费引擎顺序、缓存与默认条数；引擎 Key 走 secret-store，不进这里。 */
  webSearch: {
    enabled: boolean
    freeEngineOrder: string[]
    cacheEnabled: boolean
    defaultCount: number
  }
  /** Model used by desktop helpers (Git messages, task detection). Null until chosen in Settings. */
  pluginModel: { provider: string; modelId: string; thinkingLevel?: import('@shared/model-thinking-levels').ModelThinkingLevel } | null
  /** Mobile remote gateway (off unless the user enables it in Settings → 手机连接). */
  remote?: import('./remote/auth-store').RemoteStoredConfig
  /** 每个 WSL 发行版解析出的用户环境（home / PATH / node …），见 wsl/wsl-env.ts */
  wslEnvCache?: Record<string, import('./wsl/wsl-env').WslEnv>
  /** 每个 WSL 发行版内解析到的 pi SDK（启动时先用，后台再校验） */
  wslSdkCache?: Record<string, { at: number; value: import('./wsl/sdk-resolve').WslSdkResolution | null }>
}

const store = new Store<StoreSchema>({
  name: 'pi-desktop',
  defaults: {
    recentProjects: [],
    recentProjectsFixedOrder: false,
    currentProject: null,
    windowBounds: null,
    theme: 'system',
    iconTheme: DEFAULT_ICON_THEME,
    customTheme: null,
    customCssOverride: { enabled: false, css: '' },
    background: { shared: true },
    panelWidths: null,
    extensionOverrides: {},
    skillOverrides: {},
    skillPresentation: {},
    extensionConfigs: {},
    rightPanelPrefs: {
      files: true,
      git: true,
      terminal: true,
      browser: true,
      run: true,
      review: false,
      context: false,
      tree: false,
      'adapter:trellis': false,
    },
    rightPanelOrder: [],
    knowledgeGlobalDir: null,
    sessionTitleFollowsLatest: false,
    promptInject: { enabled: false, text: '', scope: 'global' },
    promptPolish: { ...DEFAULT_PROMPT_POLISH_CONFIG },
    language: defaultAppLanguage(),
    autoOpenLastProject: true,
    autoCheckRegistryUpdates: true,
    pythonSetupPromptHandled: false,
    builtinBillionContext: true,
    includePrereleaseUpdates: false,
    lastUpdateCheckAt: 0,
    ignoredUpdateVersion: '',
    alertSoundEnabled: true,
    alertSoundPreset: DEFAULT_ALERT_SOUND_PRESET,
    alertSoundVolume: DEFAULT_ALERT_SOUND_VOLUME,
    alertNotificationEnabled: true,
    alertOnExtensionUi: true,
    alertOnRunIdle: true,
    alertOnBackgroundRunIdle: true,
    alertOnRunFailed: true,
    aiActivityGlowEnabled: true,
    completionNotificationTimeoutSeconds: 15,
    completionNotificationPreview: 'response',
    completionNotificationOnlyWhenUnfocused: false,
    completionNotificationDndUntil: null,
    completionNotificationDelivery: 'auto',
    // Default matches DEFAULT_MAX_SESSION_WORKERS (6); 4 个会话同时跑太容易撞上池子满。
    maxSessionWorkers: 6,
    sessionWorkerIdleTimeoutMinutes: 15,
    timelineMaxAutoExpandedTools: DEFAULT_TIMELINE_MAX_AUTO_EXPANDED_TOOLS,
    timelineVisibleTurns: DEFAULT_TIMELINE_VISIBLE_TURNS,
    sessionDisplayNames: {},
    projectDisplayNames: {},
    hiddenWorktrees: [],
    agentRuntime: { mode: 'host', distro: null },
    browserSearchEngine: 'bing',
    browserDownloader: 'auto',
    browserAria2Path: '',
    browserAgentCdp: 'auto',
    browserChromeBridge: { enabled: false, port: 19825, token: '' },
    browserDownloadConnections: 16,
    sessionCapabilities: {},
    capabilityDefaults: {},
    pluginModel: null,
    imageGen: DEFAULT_IMAGE_GEN_CONFIG,
    webSearch: { enabled: true, freeEngineOrder: ['bing', 'duckduckgo', 'searxng'], cacheEnabled: true, defaultCount: 5 },
  },
  // electron-store 依赖 Electron app 推导 cwd；vitest/node 环境没有 app，缺 projectName 会直接抛
  // 「Please specify the projectName option」。生产环境 cwd 仍由 app userData 决定（不受此键影响），
  // 这里只是给非 Electron 上下文一个可解析的落盘位置。electron-store 的类型把 conf 的这个键
  // 排除了（Except<..., 'projectName'>），但运行时它就是简单透传给 conf，所以用类型断言放开。
  ...({ projectName: 'pi-desktop' } as Record<string, unknown>),
})

bindSecretStoreBacking({
  get: (k) => store.get(k as keyof StoreSchema),
  set: (k, v) => store.set(k as keyof StoreSchema, v as StoreSchema[keyof StoreSchema]),
  delete: (k) => {
    const s = store as { delete?: (key: string) => void }
    if (typeof s.delete === 'function') s.delete(k)
  },
})

/**
 * 把通知相关的默认值统一到「都通知」：后台会话完成也提醒、不在未聚焦时才打扰。
 *
 * electron-store 的 defaults 只对「缺键」生效，老用户盘里已经存着旧默认值，所以必须显式迁移一次。
 * 标记写回后不再重跑：用户之后在设置里改回去的选择要能留住。
 */
export function migrateNotificationDefaultsV2(): boolean {
  if (store.get('notificationDefaultsMigratedV2') === true) return false
  store.set('alertNotificationEnabled', true)
  store.set('alertOnExtensionUi', true)
  store.set('alertOnRunIdle', true)
  store.set('alertOnBackgroundRunIdle', true)
  store.set('alertOnRunFailed', true)
  store.set('completionNotificationOnlyWhenUnfocused', false)
  store.set('notificationDefaultsMigratedV2', true)
  return true
}

export const configStore = {
  get<K extends keyof StoreSchema>(key: K): StoreSchema[K] {
    return store.get(key)
  },

  getAll(): Partial<StoreSchema> {
    return store.store
  },

  set<K extends keyof StoreSchema>(key: K, value: StoreSchema[K]): void {
    store.set(key, value)
  },

  addRecentProject(path: string): void {
    store.set(
      'recentProjects',
      nextRecentProjects(store.get('recentProjects'), path, store.get('recentProjectsFixedOrder')),
    )
    const hidden = store.get('hiddenWorktrees') || []
    if (hidden.some((p: string) => workspacePathsEqual(p, path))) {
      store.set('hiddenWorktrees', hidden.filter((p: string) => !workspacePathsEqual(p, path)))
    }
  },

  removeRecentProject(path: string): void {
    const recent = (store.get('recentProjects') || []).filter((p: string) => !workspacePathsEqual(p, path))
    store.set('recentProjects', recent)
    // 真移除 ≠ 隐藏：顺手把可能残留的隐藏记录也清掉，不然它还会出现在「隐藏的项目」里能被恢复回来。
    const hidden = store.get('hiddenWorktrees') || []
    if (hidden.some((p: string) => workspacePathsEqual(p, path))) {
      store.set('hiddenWorktrees', hidden.filter((p: string) => !workspacePathsEqual(p, path)))
    }
  },

  hideWorktree(path: string): void {
    const hidden = store.get('hiddenWorktrees') || []
    if (!hidden.some((p: string) => workspacePathsEqual(p, path))) {
      store.set('hiddenWorktrees', uniqueWorkspacePaths([...hidden, path]))
    }
  },

  /**
   * 解除隐藏（恢复项目 / 重新添加项目）。
   *
   * 「隐藏项目」只是把项目收进 hiddenWorktrees 隐藏名单（还留在最近列表里，可在隐藏抽屉里恢复）；
   * 「从列表移除」是真移除（见 removeRecentProject），不进这份名单，两者不要混用。
   * 用户再次主动打开/添加同一个文件夹时（addRecentProject）自动解除隐藏，不会出现
   * 「明明又打开了却始终看不见」的情况。
   */
  unhideProject(path: string): void {
    const hidden = store.get('hiddenWorktrees') || []
    if (!hidden.some((p: string) => workspacePathsEqual(p, path))) return
    store.set('hiddenWorktrees', hidden.filter((p: string) => !workspacePathsEqual(p, path)))
  },

  setProjectDisplayName(path: string, name: string, isRepositoryGroup = false): void {
    const key = projectDisplayNameKey(path, isRepositoryGroup)
    if (!key) return
    const names = { ...(store.get('projectDisplayNames') || {}) }
    const trimmed = name.trim()
    if (trimmed) names[key] = trimmed
    else delete names[key]
    store.set('projectDisplayNames', names)
  },

  setExtensionOverride(extensionId: string, enabled: boolean): void {
    const overrides = store.get('extensionOverrides')
    overrides[extensionId] = enabled
    store.set('extensionOverrides', overrides)
  },

  setSkillOverride(key: string, enabled: boolean): void {
    const overrides = { ...store.get('skillOverrides') }
    if (enabled) delete overrides[key]
    else overrides[key] = false
    store.set('skillOverrides', overrides)
  },

  getSkillOverrides(): Record<string, boolean> {
    return store.get('skillOverrides') || {}
  },

  getExtensionConfig(workspaceId: string, extensionId: string): Record<string, unknown> | undefined {
    const key = `${workspaceId}:${extensionId}`
    return store.get('extensionConfigs')[key]
  },

  setExtensionConfig(workspaceId: string, extensionId: string, config: Record<string, unknown>): void {
    const configs = store.get('extensionConfigs')
    configs[`${workspaceId}:${extensionId}`] = config
    store.set('extensionConfigs', configs)
  },

  /** 右侧栏开关与排序一次写入，避免分两次 set 导致只持久化一半 */
  setRightPanelLayout(prefs: Record<string, boolean>, order: string[]): void {
    store.set('rightPanelPrefs', prefs)
    store.set('rightPanelOrder', order)
  },
}
