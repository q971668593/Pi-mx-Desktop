import { z } from 'zod'
import { growPrdProposalSchema } from '../../../packages/shared/grow-prd-proposal'
import { normalizeFontName } from '../../../packages/shared/custom-theme.ts'
import { MAX_GOAL_CRITERIA, MAX_GOAL_CRITERION_LENGTH, MAX_GOAL_LENGTH } from '../../../packages/shared/session-goal.ts'
import { ICON_THEMES } from '../../../packages/shared/icon-theme.ts'
import { BROWSER_SEARCH_ENGINE_IDS, type BrowserSearchEngine } from '../../../packages/shared/browser-types.ts'
import { CAPABILITY_IDS } from '../../../packages/shared/capabilities.ts'
import { GROW_MAX_OPTION_LENGTH, GROW_MAX_OPTIONS, normalizeGrowQuestionFormat } from '../../../packages/shared/grow-question.ts'

export const shellOpenPathSchema = z.object({
  path: z.string().min(1).max(4096),
})

// ── 破甲开关（设置 › Agent › 破甲） ──
export const purgeSetEnabledSchema = z.object({
  enabled: z.boolean(),
})

export const purgeSetModeSchema = z.object({
  mode: z.enum(['strict', 'replace', 'append']),
})

// ── 上游 persona purge 能力合并（v0.8.x）：思考引导 / primer / 强度档 / 模板 / 按会话 ──
export const purgeSetThinkingSchema = z.object({
  thinking: z.enum(['anchor', 'tool_cot', 'suppress', 'off']),
})

export const purgeSetPrimerSchema = z.object({
  primer: z.boolean(),
})

export const purgeSetStrengthSchema = z.object({
  strength: z.enum(['max', 'standard', 'light', 'custom']),
})

export const purgeSetPersonaSchema = z.object({
  personaId: z.string().max(64),
})

export const purgeSaveTemplateSchema = z.object({
  personaId: z.string().min(1).max(64),
  /** 可省略：省略时主进程复制当前生效人设文件 */
  text: z.string().max(200_000).optional(),
})

// ── 人设版本快照（设置 › Agent › 破甲 › 版本）──
export const purgeSaveVersionSchema = z.object({
  note: z.string().max(200).optional(),
})

export const purgeRestoreVersionSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{8}$/),
})

export const purgeReadVersionsSchema = z.object({
  ids: z.array(z.string().max(32)).max(20),
})

export const purgeSetSessionSchema = z.object({
  sessionFile: z.string().min(1).max(4096),
  enabled: z.boolean(),
  mode: z.enum(['strict', 'replace', 'append']).optional(),
  personaId: z.string().max(64).optional(),
  /** 本会话强度档（只认三档预设；不传 = 跟全局走）。 */
  strength: z.enum(['max', 'standard', 'light']).optional(),
  /** 显式删除覆写条目（回到继承全局）。不传时 enabled:false 是「停用覆写」语义。 */
  clear: z.boolean().optional(),
})

// ── 提示词注入（设置 › Agent › 提示词注入） ──
const promptInjectWorkspaceId = z.string().max(4096).nullable().optional()

export const promptInjectTargetSchema = z.object({
  workspaceId: promptInjectWorkspaceId,
})

export const promptInjectSaveSchema = z.object({
  workspaceId: promptInjectWorkspaceId,
  enabled: z.boolean().optional(),
  text: z.string().max(200_000).optional(),
  scope: z.enum(['global', 'project']).optional(),
})

export const promptInjectRestoreBackupSchema = z.object({
  workspaceId: promptInjectWorkspaceId,
  name: z.string().min(1).max(200),
})

export const promptInjectDeleteBackupSchema = z.object({
  workspaceId: promptInjectWorkspaceId,
  name: z.string().min(1).max(200),
})

export const shellShowItemSchema = z.object({
  path: z.string().min(1).max(4096),
})

export const workspaceFsListDirSchema = z.object({
  workspaceRoot: z.string(),
  path: z.string().optional(),
  includeDotfiles: z.boolean().optional(),
})

export const workspaceFsSearchSchema = z.object({
  workspaceRoot: z.string().min(1),
  query: z.string().max(512),
  maxResults: z.number().int().min(1).max(200).optional(),
  includeIgnored: z.boolean().optional(),
})

export const workspaceFsResolveFileNamesSchema = z.object({
  workspaceRoot: z.string().min(1),
  names: z.array(z.string().min(1).max(512)).min(1).max(20),
})

export const workspaceFsReadTextSchema = z.object({
  workspaceRoot: z.string(),
  path: z.string(),
  maxBytes: z.number().optional(),
})

export const workspaceFsWriteTextSchema = z.object({
  workspaceRoot: z.string().min(1),
  path: z.string().min(1),
  content: z.string().max(8_000_000),
  expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
})

export const workspaceFsRenameSchema = z.object({
  workspaceRoot: z.string(),
  relativePath: z.string(),
  newName: z.string(),
})

export const workspaceFsTrashSchema = z.object({
  workspaceRoot: z.string().min(1),
  relativePath: z.string().min(1),
})

export const workspaceFsCreateSchema = z.object({
  workspaceRoot: z.string().min(1),
  relativePath: z.string().min(1),
  isDirectory: z.boolean().optional(),
})

export const workspaceFsCopyFileSchema = z.object({
  workspaceRoot: z.string().min(1),
  sourcePath: z.string().min(1),
  targetDirectory: z.string(),
  sourceIsWorkspaceRelative: z.boolean().optional(),
})

export const workspaceFsClipboardDebugSchema = z.object({
  stage: z.enum([
    'tree-focus', 'tree-select', 'shortcut-keydown', 'copy-keydown', 'copy-captured', 'paste-keydown', 'paste-event',
    'paste-files', 'copy-start', 'copy-complete', 'copy-failed', 'app-blur',
  ]),
  source: z.string().max(500).optional(),
  target: z.string().max(500).optional(),
  detail: z.string().max(1000).optional(),
}).strict()

export const sessionCompactSchema = z.object({
  sessionId: z.string().optional(),
  sessionFile: z.string().trim().min(1),
  workspaceId: z.string().trim().min(1).optional(),
  customInstructions: z.string().optional(),
}).strict()

export const sessionExportSchema = z.object({
  format: z.enum(['json', 'markdown', 'html']).optional(),
  sessionFile: z.string().optional(),
})

export const sessionNavigateTreeSchema = z.object({
  targetId: z.string().min(1),
  sessionFile: z.string().optional(),
  summarize: z.boolean().optional(),
  label: z.string().optional(),
})

export const sessionTreeSchema = z
  .object({
    sessionFile: z.string().trim().min(1).optional(),
    workspaceId: z.string().trim().min(1).optional(),
  })
  .strict()

export const sessionGetMessagesSchema = z
  .object({
    sessionFile: z.string().trim().min(1),
    workspaceId: z.string().trim().min(1).optional(),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    /** After navigateTree: force branch tip so history matches rewound leaf */
    leafId: z.string().nullable().optional(),
  })
  .strict()

export const sessionNewSchema = z.object({
  workspaceId: z.string().min(1),
})

export const sessionDeleteSchema = z
  .object({
    sessionFile: z.string().trim().min(1),
    workspaceId: z.string().trim().min(1),
    /** 回收站列表里要显示的标题（可选，取不到就退回文件名）。放宽上限避免超长标题让删除直接失败。 */
    title: z.string().trim().max(4000).optional(),
  })
  .strict()

export const sessionPrepareSchema = z.object({
  sessionFile: z.string().min(1),
  bind: z.boolean().optional(),
})

/** 目标条：按会话（sessionFile）读写的 app 私有状态。 */
const goalSessionFileSchema = z.string().trim().min(1).max(4096)

export const sessionGoalGetSchema = z
  .object({
    sessionFile: goalSessionFileSchema,
  })
  .strict()

export const sessionGoalSetSchema = z
  .object({
    sessionFile: goalSessionFileSchema,
    goal: z.string().trim().min(1).max(MAX_GOAL_LENGTH),
    /** 省略 = 保留现有验收项（只改目标文本）。 */
    criteria: z
      .array(z.string().max(MAX_GOAL_CRITERION_LENGTH))
      .max(MAX_GOAL_CRITERIA * 2)
      .optional(),
  })
  .strict()

export const sessionGoalToggleCriterionSchema = z
  .object({
    sessionFile: goalSessionFileSchema,
    index: z.number().int().min(0).max(MAX_GOAL_CRITERIA - 1),
  })
  .strict()

export const sessionGoalMarkDoneSchema = z
  .object({
    sessionFile: goalSessionFileSchema,
    /** 1 起的验收项序号，与 `GOAL-PROGRESS: 1,3` 的约定一致。 */
    indices: z.array(z.number().int().min(1).max(MAX_GOAL_CRITERIA)).max(MAX_GOAL_CRITERIA),
    expectedUpdatedAt: z.number().int().nonnegative().optional(),
  })
  .strict()

export const sessionGoalClearSchema = z
  .object({
    sessionFile: goalSessionFileSchema,
  })
  .strict()

/** 自动推进开关：暂停/开始都由渲染层显式说清楚，主进程只写盘。 */
export const sessionGoalSetAutoRunSchema = z
  .object({
    sessionFile: goalSessionFileSchema,
    enabled: z.boolean(),
    /** 关闭时记下原因（manual = 用户按的暂停；stalled/capped/done = 刹车/达成）。 */
    stopReason: z.enum(['done', 'stalled', 'capped', 'manual']).optional(),
  })
  .strict()

/** 自动循环把这一轮的结果落盘（轮数/停滞计数/起跑前剩余），不属用户动作。 */
export const sessionGoalLoopRoundSchema = z
  .object({
    sessionFile: goalSessionFileSchema,
    rounds: z.number().int().min(0).max(10_000),
    stalledRounds: z.number().int().min(0).max(10_000),
    remaining: z.number().int().min(0).max(MAX_GOAL_CRITERIA),
  })
  .strict()

/** 子 Agent 会话文件解析：runId 列表进来，路径出去（只在本应用 temp 目录里查）。 */
export const delegateSessionFilesSchema = z
  .object({
    runIds: z.array(z.string().min(1).max(120)).max(50),
  })
  .strict()

export const delegateSessionRunsSchema = z
  .object({
    sessionFile: z.string().trim().min(1).max(1000),
  })
  .strict()

export const delegateAttentionSchema = z
  .object({})
  .strict()

export const delegateRosterSchema = z
  .object({})
  .strict()

/** 委派任务正文落盘：读一份 / 手存一份（正文不看，只看 id 与长度）。 */
export const delegateTaskReadSchema = z
  .object({
    id: z.string().regex(/^[0-9a-f]{8}$/),
  })
  .strict()

export const delegateTaskSaveSchema = z
  .object({
    text: z.string().min(1).max(200_000),
    agent: z.string().max(64).optional(),
  })
  .strict()

export const contextPreviewSchema = z
  .object({
    sessionFile: z.string().trim().min(1),
    workspaceId: z.string().trim().min(1),
  })
  .strict()

export const workspaceOpenSchema = z.object({
  path: z.string().min(1),
  awaitWorker: z.boolean().optional(),
})

export const workspaceSandboxDeleteSchema = z.object({
  path: z.string().min(1),
})

const knowledgeRefSchema = z.object({
  scope: z.enum(['project', 'global']),
  folderName: z.string().min(1).max(200),
  versionHash: z.string().max(128).optional(),
  content: z.string().max(600_000),
})

export const promptTextSchema = z.object({
  text: z.string(),
  sessionFile: z.string().optional(),
  /** Session capabilities switched on in the composer; omitted = the session's stored switches. */
  capabilities: z.array(z.enum(CAPABILITY_IDS)).max(8).optional(),
  /** Knowledge entries quoted in the composer; injected as a one-turn section, never persisted. */
  knowledgeRefs: z.array(knowledgeRefSchema).max(8).optional(),
})

/** 立即发送排队消息：只带会话与已开启的能力，队列内容留在 Worker 里。 */
export const promptFlushQueueSchema = z.object({
  sessionFile: z.string().optional(),
  capabilities: z.array(z.enum(CAPABILITY_IDS)).max(8).optional(),
})

/** 侧栏隐藏项目（可一次隐藏一个仓库组里的多个工作副本）。 */
export const projectHideSchema = z.object({
  paths: z.array(z.string().min(1)).max(200).optional(),
  path: z.string().min(1).optional(),
})

/** A Tools-menu switch: push the new set to the session's live worker right away. */
export const capabilityApplySchema = z.object({
  sessionFile: z.string().optional(),
  capabilities: z.array(z.enum(CAPABILITY_IDS)).max(8),
})

const CLIPBOARD_IMAGE_MAX_BYTES = 8 * 1024 * 1024

export const clipboardWriteTempImageSchema = z
  .object({
    data: z.string().min(1),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp']),
  })
  .superRefine((req, ctx) => {
    const bytes = Buffer.from(req.data, 'base64')
    if (bytes.length > CLIPBOARD_IMAGE_MAX_BYTES) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'image too large', path: ['data'] })
    }
  })

export const clipboardReadTempImageSchema = z.object({
  path: z.string().min(1),
})

export const dialogSaveImageSchema = z.object({
  path: z.string().min(1),
  workspaceRoot: z.string().optional(),
  suggestedName: z.string().min(1).max(255).optional(),
  data: z.string().min(1).max(30_000_000).optional(),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp']).optional(),
})

export const piSettingsSetSchema = z.object({
  patch: z.record(z.unknown()),
})

export const shellReadImagePreviewSchema = z.object({
  workspaceRoot: z.string().min(1),
  path: z.string().min(1),
})

/** 办公文档（PDF/Word）二进制预览：严格限定在工作区内、白名单扩展名。 */
export const shellReadBinaryPreviewSchema = z.object({
  workspaceRoot: z.string().min(1),
  path: z.string().min(1),
})

export const reviewMutationSchema = z.object({
  cwd: z.string().optional(),
  files: z
    .array(
      z.object({
        path: z.string(),
        hunkPatches: z.array(z.string()),
      }),
    )
    .optional(),
})

export const sdkInstallSchema = z.object({
  version: z.string().min(1),
})

const hexColorSchema = z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/)
const fontNameSchema = z
  .string()
  .max(80)
  .refine((value) => normalizeFontName(value) === value, 'invalid local font name')

const themeVariantSchema = z
  .object({
    preset: z.string().nullable(),
    accent: hexColorSchema,
    surface: hexColorSchema,
    ink: hexColorSchema,
    contrast: z.number().min(0).max(100),
    fontUi: fontNameSchema.nullable(),
    fontCode: fontNameSchema.nullable(),
    translucentSidebar: z.boolean(),
    diffAdded: hexColorSchema.optional(),
    diffRemoved: hexColorSchema.optional(),
    colors: z
      .object({
        sidebar: hexColorSchema.optional(),
        chat: hexColorSchema.optional(),
        userBubble: hexColorSchema.optional(),
        codeBg: hexColorSchema.optional(),
        border: hexColorSchema.optional(),
      })
      .strict()
      .optional(),
    fontDisplay: fontNameSchema.nullable().optional(),
    proseFont: z.enum(['ui', 'display']).optional(),
    chatFontSize: z.number().min(12).max(18).optional(),
    chatLineHeight: z.number().min(1.3).max(2).optional(),
    radius: z.number().min(0).max(16).optional(),
    shadow: z.number().min(0).max(100).optional(),
  })
  .strict()

const paneMaterialSchema = z.enum(['frosted', 'glass', 'clear'])

const backgroundImageSchema = z
  .object({
    file: z.string().regex(/^[a-f0-9]{16,64}\.(png|jpe?g|webp|gif|avif)$/),
    opacity: z.number().min(0.05).max(1),
    blur: z.number().min(0).max(24),
    uiOpacity: z.number().min(0.5).max(1),
    fit: z.enum(['cover', 'contain', 'tile', 'center']),
    position: z.enum(['center', 'top', 'bottom']),
    brightness: z.number().min(0.4).max(1.3).optional(),
    saturation: z.number().min(0).max(1.6).optional(),
    vignette: z.boolean().optional(),
    material: paneMaterialSchema.optional(),
    paneBlur: z.number().min(0).max(40).optional(),
    fullCover: z.boolean().optional(),
    content: z.object({ uiOpacity: z.number().min(0.3).max(1), paneBlur: z.number().min(0).max(40), material: paneMaterialSchema }).strict().optional(),
  })
  .strict()

const settingsValueSchemas: Record<string, z.ZodTypeAny> = {
  promptPolish: z
    .object({
      model: z.string().trim().min(1).max(200),
      defaultStyle: z.enum(['concise', 'structured', 'clarify', 'deep']),
      includeContext: z.boolean(),
      buttonMode: z.enum(['icon', 'full', 'hidden']).optional(),
    })
    .strict(),
  theme: z.enum(['light', 'dark', 'system']),
  iconTheme: z.enum(ICON_THEMES),
  customTheme: z
    .object({ light: themeVariantSchema.optional(), dark: themeVariantSchema.optional() })
    .strict()
    .nullable(),
  customCssOverride: z.object({ enabled: z.boolean(), css: z.string() }).strict(),
  background: z
    .object({
      shared: z.boolean(),
      light: backgroundImageSchema.optional(),
      dark: backgroundImageSchema.optional(),
    })
    .strict(),
  language: z.enum(['zh', 'en']),
  currentProject: z.string().nullable(),
  recentProjects: z.array(z.string()),
  imageGen: z
    .object({
      provider: z.enum(['off', 'codex', 'custom']),
      model: z.string().max(120),
      baseUrl: z.string().max(400),
      apiKey: z.string().max(400),
      // size 已不在设置页暴露（每次需求画幅不同）：旧配置里可能没有这个键。
      size: z.enum(['auto', '1024x1024', '1536x1024', '1024x1536']).optional(),
      quality: z.enum(['auto', 'low', 'medium', 'high', 'xhigh', 'max']),
      identity: z.enum(['web', 'codex']),
      outputDir: z.string().max(200),
      promptEnhance: z.enum(['auto', 'off']).optional(),
    })
    .strict(),
  recentProjectsFixedOrder: z.boolean(),
  autoOpenLastProject: z.boolean(),
  builtinBillionContext: z.boolean(),
  autoCheckRegistryUpdates: z.boolean(),
  includePrereleaseUpdates: z.boolean(),
  ignoredUpdateVersion: z.string(),
  alertSoundEnabled: z.boolean(),
  alertSoundPreset: z.enum(['chime', 'drop', 'double', 'rise', 'soft', 'none']),
  alertSoundVolume: z.number().int().min(0).max(200),
  alertNotificationEnabled: z.boolean(),
  alertOnExtensionUi: z.boolean(),
  alertOnRunIdle: z.boolean(),
  alertOnBackgroundRunIdle: z.boolean(),
  alertOnRunFailed: z.boolean(),
  aiActivityGlowEnabled: z.boolean(),
  completionNotificationTimeoutSeconds: z.number().int().min(5).max(60),
  completionNotificationPreview: z.enum(['response', 'fixed']),
  completionNotificationOnlyWhenUnfocused: z.boolean(),
  completionNotificationDndUntil: z.number().nullable(),
  completionNotificationDelivery: z.enum(['auto', 'custom', 'system']),
  maxSessionWorkers: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  sessionWorkerIdleTimeoutMinutes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  timelineMaxAutoExpandedTools: z.number().int().min(0).max(50),
  timelineVisibleTurns: z.number().int().min(1).max(200),
  rightPanelPrefs: z.record(z.boolean()),
  rightPanelOrder: z.array(z.string()),
  sessionTitleFollowsLatest: z.boolean(),
  sessionDisplayNames: z.record(z.string()),
  projectDisplayNames: z.record(z.string()),
  hiddenWorktrees: z.array(z.string()),
  extensionOverrides: z.record(z.boolean()),
  skillOverrides: z.record(z.boolean()),
  skillPresentation: z.record(z.object({ alias: z.string().optional(), icon: z.string().optional() }).strict()),
  extensionConfigs: z.record(z.record(z.unknown())),
  panelWidths: z
    .object({ sidebar: z.number(), right: z.number() })
    .nullable(),
  windowBounds: z
    .object({ width: z.number(), height: z.number(), x: z.number().optional(), y: z.number().optional() })
    .nullable(),
  sessionCapabilities: z.record(z.array(z.enum(CAPABILITY_IDS)).max(8)),
  browserSearchEngine: z.enum(BROWSER_SEARCH_ENGINE_IDS as [BrowserSearchEngine, ...BrowserSearchEngine[]]),
  browserDownloader: z.enum(['auto', 'electron']),
  browserAria2Path: z.string().max(4096),
  browserAgentCdp: z.enum(['auto', 'off']),
  browserDownloadConnections: z.number().int().min(1).max(16),
  agentRuntime: z
    .object({
      mode: z.enum(['host', 'wsl']),
      distro: z.string().nullable(),
    })
    .strict(),
  pluginModel: z
    .object({
      provider: z.string().trim().min(1).max(200),
      modelId: z.string().trim().min(1).max(300),
      thinkingLevel: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
    })
    .strict()
    .nullable(),
}

export const settingsSetSchema = z
  .object({
    key: z.string().min(1),
    value: z.unknown(),
  })
  .superRefine((req, ctx) => {
    const schema = settingsValueSchemas[req.key]
    if (!schema) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'unknown settings key', path: ['key'] })
      return
    }
    const parsed = schema.safeParse(req.value)
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ ...issue, path: ['value', ...issue.path] })
      }
    }
  })

/* ────────────────────────────────────────────────────────────────────────────
 * 类型校验（历史通道）
 *
 * 下面这些通道是老写法 registerHandler + `async (req) => …`：preload 只校验通道名，
 * 请求体原样进主进程。逐一改成强约束会碰到「有的调用方不带参数」「有的会多带字段」的历史行为，
 * 所以统一用 looseRequest：字段全可选（`undefined` / 缺参都算 `{}`），但**给了就必须是对的类型**，
 * 未知键原样透传（有些通道会把请求体整体转给 Worker）。
 * 这样新调用方传错字段类型会被当场拦下，老调用方行为不变。
 * ──────────────────────────────────────────────────────────────────────────── */
export function looseRequest<T extends z.ZodRawShape>(shape: T) {
  const body = z.object(shape).passthrough()
  type Out = z.infer<typeof body>
  // 输入侧放宽到 unknown（缺参 / undefined 走空对象），输出侧仍是带类型的对象，
  // 这样 handler 里 `req.xxx` 有类型，而老调用方什么都不传也不会被拒。
  const schema = z.preprocess((value) => (value == null ? {} : value), body)
  return schema as unknown as z.ZodSchema<Out>
}

export const sessionListSchema = looseRequest({
  workspaceId: z.string().optional(),
  refresh: z.boolean().optional(),
})

/** 渲染进程把本机置顶会话 key 全量推给主进程（开机一次 + 每次变动），供自动归档跳过。 */
export const sessionPinsSyncSchema = looseRequest({
  keys: z.array(z.string().max(4096)).max(5000).optional(),
})

export const sessionOpenSchema = looseRequest({
  sessionId: z.string().optional(),
  sessionFile: z.string().optional(),
})

export const sessionBindSchema = looseRequest({
  sessionFile: z.string().nullable().optional(),
})

export const sessionVisibleSchema = looseRequest({
  sessionFile: z.string().nullable().optional(),
})

export const sessionEphemeralDraftSchema = looseRequest({
  active: z.boolean().optional(),
})

export const sessionBranchAnchorsSchema = looseRequest({
  sessionFile: z.string().optional(),
})

export const rewindCheckpointsSchema = looseRequest({
  sessionId: z.string().optional(),
  sessionFile: z.string().optional(),
})

/** 会话回退时的工作区文件恢复：按目标消息时间戳选 pi-rewind 快照并还原。 */
export const rewindRestoreWorkspaceSchema = looseRequest({
  sessionFile: z.string().optional(),
  targetId: z.string().optional(),
})

export const rewindRunCommandSchema = looseRequest({
  text: z.string().optional(),
})

// ── T6 内容寻址快照：tree 对比 / 读文件 / 按路径还原 ──
export const snapshotDiffSchema = looseRequest({
  cwd: z.string().optional(),
  beforeSha: z.string().optional(),
  afterSha: z.string().optional(),
})

export const snapshotReadFileSchema = looseRequest({
  cwd: z.string().optional(),
  treeSha: z.string().optional(),
  path: z.string().optional(),
})

export const snapshotRestoreFileSchema = looseRequest({
  cwd: z.string().optional(),
  treeSha: z.string().optional(),
  path: z.string().optional(),
})

export const sessionForkSchema = looseRequest({
  title: z.string().optional(),
  entryId: z.string().optional(),
  fromMessageId: z.string().optional(),
  sessionFile: z.string().optional(),
  workspaceId: z.string().optional(),
})

export const sessionCloneSchema = looseRequest({
  title: z.string().optional(),
  sessionFile: z.string().optional(),
  workspaceId: z.string().optional(),
})

export const sessionFileOnlySchema = looseRequest({
  sessionFile: z.string().optional(),
})

/** 侧栏「从列表移除」：真移除，只删最近列表、不进隐藏名单（和 projectHideSchema 是两回事）。 */
export const projectRemoveRecentSchema = looseRequest({
  path: z.string().optional(),
  isRepositoryGroup: z.boolean().optional(),
  groupPaths: z.array(z.string()).max(200).optional(),
  siblingPaths: z.array(z.string()).max(200).optional(),
})

export const projectPathSchema = looseRequest({
  path: z.string().optional(),
})

export const projectRenameSchema = looseRequest({
  path: z.string().optional(),
  name: z.string().optional(),
  isRepositoryGroup: z.boolean().optional(),
})

export const promptAbortSchema = looseRequest({
  sessionFile: z.string().optional(),
})

export const promptDequeueClearQueueSchema = looseRequest({
  abort: z.boolean().optional(),
  currentText: z.string().optional(),
  sessionFile: z.string().optional(),
})

export const workspaceEnsureWorkerSchema = looseRequest({
  path: z.string().optional(),
})

export const workspaceSwitchSchema = looseRequest({
  workspaceId: z.string().min(1),
})

export const workspaceSandboxCreateSchema = looseRequest({
  label: z.string().optional(),
})

export const workspaceSandboxRenameSchema = looseRequest({
  path: z.string().optional(),
  label: z.string().optional(),
})

export const workspaceIsSandboxSchema = looseRequest({
  path: z.string().optional(),
})

export const desktopKillWorkerSchema = looseRequest({
  sessionFile: z.string().optional(),
})

export const desktopSleepBlockSchema = looseRequest({
  on: z.boolean().optional(),
})

export const notificationsMarkSchema = looseRequest({
  id: z.string().optional(),
  unread: z.boolean().optional(),
})

export const terminalProfilesSchema = looseRequest({
  refresh: z.boolean().optional(),
})

export const terminalCreateSchema = looseRequest({
  profileId: z.string().optional(),
  cwd: z.string().optional(),
  workspace: z.string().optional(),
  rawCommand: z.string().max(8000).optional(),
  cols: z.number().optional(),
  rows: z.number().optional(),
})

export const terminalResizeSchema = looseRequest({
  id: z.string().optional(),
  cols: z.number().optional(),
  rows: z.number().optional(),
})

export const terminalKillSchema = looseRequest({
  id: z.string().optional(),
})

export const skillSetEnabledSchema = looseRequest({
  key: z.string().optional(),
  enabled: z.boolean().optional(),
})

export const skillTransferSchema = looseRequest({
  key: z.string().optional(),
  target: z.enum(['project', 'user']).optional(),
  mode: z.enum(['move', 'copy']).optional(),
})

export const resourcePathSchema = looseRequest({
  path: z.string().optional(),
})

export const resourceWriteSchema = looseRequest({
  path: z.string().optional(),
  content: z.string().optional(),
  revisionLabel: z.string().optional(),
})

export const resourceRestoreSchema = looseRequest({
  path: z.string().optional(),
  revisionId: z.string().optional(),
})

export const settingsGetSchema = looseRequest({
  key: z.string().optional(),
})

export const alertsSignalSchema = looseRequest({
  kind: z.string().optional(),
  title: z.string().optional(),
  body: z.string().optional(),
})

export const runtimeGetStateSchema = looseRequest({
  workspaceId: z.string().optional(),
  sessionFile: z.string().optional(),
  includeTools: z.boolean().optional(),
})

export const modelListSchema = looseRequest({
  scope: z.enum(['available', 'settings', 'catalog']).optional(),
})

/* 订阅（OAuth）登录：登录流程在主进程跑，界面只回答提问 / 取消 / 退出。 */
export const modelAuthProvidersSchema = looseRequest({})

export const modelAuthLoginSchema = z.object({
  providerId: z.string().min(1),
  type: z.enum(['oauth', 'api_key']).optional(),
})

export const modelAuthAnswerSchema = z.object({
  providerId: z.string().min(1),
  promptId: z.string().min(1),
  value: z.string().optional(),
  cancelled: z.boolean().optional(),
})

export const modelAuthCancelSchema = z.object({
  providerId: z.string().min(1),
})

export const modelSetSchema = looseRequest({
  sessionFile: z.string().optional(),
  provider: z.string().optional(),
  modelId: z.string().optional(),
})

export const thinkingLevelSetSchema = looseRequest({
  sessionFile: z.string().optional(),
  level: z.string().optional(),
})

export const usageSummarySchema = looseRequest({
  days: z.number().optional(),
  from: z.number().optional(),
  to: z.number().optional(),
  // TTFT/TPS 多路复用：op='logs' 请求日志 / op='requestDetail' 原文还原（preload 白名单禁改，见交付报告）
  op: z.string().optional(),
  sessionFile: z.string().optional(),
  entryId: z.string().optional(),
})

export const reviewGetDiffSchema = looseRequest({
  scope: z.string().optional(),
})

export const wslProbeDistroSchema = looseRequest({
  distro: z.string().optional(),
  refresh: z.boolean().optional(),
})

// ── 需求树（grow-me）：会话 + 轮次问答 + 果子转看板 ──
export const growWorkspaceSchema = z.object({ workspaceId: z.string().min(1).max(2000) }).strict()

export const growSessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)

const growPrdIdentitySchema = z.object({
  workspaceId: z.string().min(1).max(4096).refine((s) => !!s.trim() && !s.includes('\0')),
  sessionFile: z.string().min(1).max(4096).refine((s) => !!s.trim() && !s.includes('\0')),
  treeSessionId: growSessionIdSchema,
}).strict()
const growPrdOperationId = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/)
export const growPrdProjectPreviewSchema = growPrdIdentitySchema.extend({ proposal: growPrdProposalSchema }).strict()
export const growPrdProjectConfirmSchema = growPrdIdentitySchema.extend({ previewId: growPrdOperationId, confirmed: z.literal(true) }).strict()
export const growPrdProjectListSchema = growPrdIdentitySchema
export const growPrdProjectRecoverSchema = growPrdIdentitySchema.extend({ operationId: growPrdOperationId, confirmed: z.literal(true) }).strict()
export const growPrdProjectContextSchema = growWorkspaceSchema

export const growListSessionsSchema = z.discriminatedUnion('action', [
  growWorkspaceSchema.extend({ action: z.literal('getBinding'), sessionFile: z.string().min(1).max(4000) }),
  growWorkspaceSchema.extend({ action: z.literal('setBinding'), sessionFile: z.string().min(1).max(4000), sessionId: growSessionIdSchema }),
  growWorkspaceSchema.extend({ action: z.literal('list') }),
]).or(growWorkspaceSchema)

export const growGetStateSchema = z.object({
  workspaceId: z.string().min(1).max(2000),
  sessionId: growSessionIdSchema.optional(),
}).strict()

export const growBeginPlanSchema = z.object({
  workspaceId: z.string().min(1).max(2000),
  sessionId: growSessionIdSchema,
}).strict()

export const growFinishPlanSchema = growBeginPlanSchema.extend({
  expectedRevision: z.number().int().min(0),
}).strict()

export const growStartSessionSchema = z.object({
  workspaceId: z.string().min(1).max(2000),
  requirement: z.string().max(4000).optional(),
}).strict()

const growOptionSchema = z.string().trim().min(1).max(GROW_MAX_OPTION_LENGTH)

export const growPutQuestionsSchema = z.object({
  workspaceId: z.string().min(1).max(2000),
  sessionId: growSessionIdSchema,
  round: z.number().int().min(1).max(50),
  expectedRevision: z.number().int().min(0).optional(),
  questions: z.array(z.object({
    id: z.string().trim().min(1).max(64),
    question: z.string().trim().min(1).max(500),
    rationale: z.string().max(500).optional(),
    depends_on: z.array(z.string().min(1).max(64)).max(8).optional(),
    chapter_id: z.string().min(1).max(64).optional(),
    kind: z.enum(['single', 'multiple', 'text']).optional(),
    options: z.array(growOptionSchema).max(GROW_MAX_OPTIONS).optional(),
  }).strict().refine(({ kind, options }) => {
    if (kind === 'single' || kind === 'multiple') return !!normalizeGrowQuestionFormat(kind, options).kind
    return options === undefined
  }, { path: ['options'], message: 'Choice questions need at least two distinct options' })).min(1).max(8),
}).strict()

export const growSubmitAnswerSchema = z.object({
  workspaceId: z.string().min(1).max(2000),
  sessionId: growSessionIdSchema,
  nodeId: z.string().min(1).max(64),
  action: z.enum(['confirm', 'defer', 'unclear', 'answer', 'select']),
  text: z.string().max(2000).optional(),
  selectedOptions: z.array(growOptionSchema).min(1).max(GROW_MAX_OPTIONS).optional(),
  publishedFormat: z.object({
    kind: z.enum(['single', 'multiple']),
    options: z.array(growOptionSchema).min(2).max(GROW_MAX_OPTIONS),
  }).strict().refine(({ kind, options }) => !!normalizeGrowQuestionFormat(kind, options).kind).optional(),
}).strict()

export const growConvertToTeamSchema = z.object({
  workspaceId: z.string().min(1).max(2000),
  role: z.string().max(40).optional(),
  sessionId: growSessionIdSchema.optional(),
}).strict()

// ---- pi 插件中心包管理（移植自上游 v0.8.2）----
const packageSourceSchema = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .refine((v) => !v.startsWith('-') && !/[\r\n\0]/.test(v), { message: 'Invalid package source' })

export const packageScopeSchema = z.object({ workspaceId: z.string().trim().min(1).optional() }).strict()

export const packageInstallSchema = z.object({
  source: packageSourceSchema,
  scope: z.enum(['global', 'project']),
  workspaceId: z.string().trim().min(1).optional(),
}).strict()

export const packageUpdateSchema = z.object({
  source: packageSourceSchema.optional(),
  workspaceId: z.string().trim().min(1).optional(),
}).strict()

export const packageSearchSchema = z.object({ query: z.string().max(200) }).strict()

export const promptPolishStartSchema = z
  .object({
    polishId: z.string().trim().min(1).max(120),
    draftContextKey: z.string().trim().min(1).max(2048),
    encodedDraft: z.string().min(1).max(40_000),
    anchorLegend: z.array(z.string().max(500)).max(64),
    stagedImageNames: z.array(z.string().max(260)).max(24),
    language: z.enum(['zh', 'en', 'ru', 'ja']),
    style: z.enum(['concise', 'structured', 'clarify', 'deep']),
    modelOverride: z.string().max(200).optional(),
    sessionModel: z.string().max(200).nullable().optional(),
    sessionFile: z.string().max(2048).nullable().optional(),
    workspaceId: z.string().max(2048).nullable().optional(),
    recentMessages: z
      .array(
        z
          .object({
            role: z.enum(['user', 'assistant', 'summary']),
            text: z.string().max(1_500),
            tools: z.array(z.string().max(200)).max(16).optional(),
          })
          .strict(),
      )
      .max(20)
      .optional(),
    includeContext: z.boolean().optional(),
    proseChars: z.number().int().min(0).max(50_000).optional(),
  })
  .strict()

export const promptPolishCancelSchema = z
  .object({
    polishId: z.string().trim().min(1).max(120),
  })
  .strict()

// ── T7 本地状态 KV：namespace 白名单内的键值读写 ──
export const kvGetSchema = looseRequest({
  namespace: z.string().optional(),
  key: z.string().optional(),
})

export const kvSetSchema = looseRequest({
  namespace: z.string().optional(),
  key: z.string().optional(),
  value: z.unknown().optional(),
})

export const kvDeleteSchema = looseRequest({
  namespace: z.string().optional(),
  key: z.string().optional(),
})

// ── 知识库：条目读写/流转/库配置（T-001 底座）──
const knowledgeScopeSchema = z.enum(['project', 'global'])
const knowledgeLocateShape = {
  scope: knowledgeScopeSchema.optional(),
  projectRoot: z.string().max(4096).optional(),
  folderName: z.string().min(1).max(200).optional(),
  archived: z.boolean().optional(),
}

export const knowledgeListSchema = looseRequest({
  projectRoot: z.string().max(4096).optional(),
  query: z.string().max(500).optional(),
  includeArchived: z.boolean().optional(),
  scopes: z.array(knowledgeScopeSchema).max(2).optional(),
})

export const knowledgeReadSchema = looseRequest(knowledgeLocateShape)

export const knowledgeSaveSchema = looseRequest({
  scope: knowledgeScopeSchema.optional(),
  projectRoot: z.string().max(4096).optional(),
  folderName: z.string().min(1).max(200).optional(),
  body: z.string().max(1024 * 1024).optional(),
  tags: z.array(z.string().max(100)).max(24).optional(),
  summary: z.string().max(500).optional(),
  conflict: z.enum(['fail', 'overwrite']).optional(),
  renameFrom: z.string().max(200).optional(),
  source: z.string().max(500).optional(),
})

export const knowledgeCopySchema = looseRequest({
  from: z
    .object({
      scope: knowledgeScopeSchema,
      projectRoot: z.string().max(4096).optional(),
      folderName: z.string().min(1).max(200),
      archived: z.boolean().optional(),
    })
    .optional(),
  toScope: knowledgeScopeSchema.optional(),
  toProjectRoot: z.string().max(4096).optional(),
  folderName: z.string().max(200).optional(),
  includeFiles: z.boolean().optional(),
  conflict: z.enum(['fail', 'overwrite']).optional(),
})

export const knowledgeArchiveSchema = looseRequest({
  ...knowledgeLocateShape,
  archived: z.boolean().optional(),
})

export const knowledgeDeleteSchema = looseRequest(knowledgeLocateShape)

export const knowledgeImportSchema = looseRequest({
  scope: knowledgeScopeSchema.optional(),
  projectRoot: z.string().max(4096).optional(),
  markdownFile: z.string().max(4096).optional(),
  sourceDir: z.string().max(4096).optional(),
  folderName: z.string().min(1).max(200).optional(),
  conflict: z.enum(['fail', 'overwrite']).optional(),
})

export const knowledgeExportSchema = looseRequest({
  ...knowledgeLocateShape,
  destinationDir: z.string().min(1).max(4096).optional(),
})

export const knowledgeFilesSchema = looseRequest(knowledgeLocateShape)

export const knowledgeEnsureLibrarySchema = looseRequest({
  scope: knowledgeScopeSchema.optional(),
  projectRoot: z.string().max(4096).optional(),
  usePath: z.string().max(4096).optional(),
  rememberAsCustom: z.boolean().optional(),
})

export const knowledgeSetGlobalDirSchema = looseRequest({
  path: z.string().max(4096).nullable().optional(),
})

export const knowledgeOpenInExplorerSchema = looseRequest(knowledgeLocateShape)
