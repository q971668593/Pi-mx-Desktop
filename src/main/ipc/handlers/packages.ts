/**
 * 插件中心包管理（移植自上游 v0.8.2 `ipc/handlers/packages.ts`）：
 * `pi list` / `pi install` / `pi remove` / `pi update` / `pi update --models` 走 SDK
 * 自带的 DefaultPackageManager，在预览进程（含 WSL）里执行，桌面端与终端 pi 共用
 * 同一份 settings.json 与同一份安装目录。另含 npm registry 的 pi-package 搜索与
 * 本机 gh/git 账号只读状态卡片。
 */
import { net } from 'electron'
import { errorMessage } from '@shared/error-message'
import { awaitWslVm } from '../../wsl/wsl-env'
import { workerManager } from '../../worker-manager'
import { configStore } from '../../config-store'
import { resolveActiveAgentDir } from '../../agent-dir'
import { sessionPreviewProcess } from '../../session-preview-process'
import { invalidateExtensionProbeCache } from '../../extension-probe-cache'
import { invalidateAdapterCatalog } from '../../../extension-compat/adapter-loader'
import { z } from 'zod'
import { registerHandlerWithSchema } from '../registry'
import { loadAdapterCatalog, prepareAdapterCatalog } from '../../../extension-compat/adapter-loader'
import { packageInstallSchema, packageScopeSchema, packageSearchSchema, packageUpdateSchema } from '../schemas'
import { searchPiPackages } from '../../pi-package-search'

type Op = 'list' | 'install' | 'remove' | 'update' | 'checkUpdates' | 'refreshModels'

function projectDir(workspaceId?: string): string | null {
  const raw = workspaceId?.trim() || workerManager.cwd || configStore.get('currentProject')
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null
}

async function run<T extends Record<string, unknown>>(
  op: Op,
  req: { workspaceId?: string; source?: string; local?: boolean },
): Promise<T> {
  await awaitWslVm()
  const project = projectDir(req.workspaceId)
  if (req.local && !project) throw new Error('PACKAGE_NO_PROJECT')
  return sessionPreviewProcess.packageOp<T>({
    op,
    cwd: project || process.cwd(),
    agentDir: resolveActiveAgentDir(),
    ...(req.source ? { source: req.source } : {}),
    ...(req.local ? { local: true } : {}),
  })
}

/** 安装内容变化后：扩展探针与适配器缓存作废，运行中的会话热重载资源。 */
async function afterPackagesChanged(): Promise<void> {
  invalidateExtensionProbeCache()
  invalidateAdapterCatalog()
  if (workerManager.isRunning) await workerManager.reloadResources().catch(() => undefined)
}

function fail(e: unknown): { ok: false; error: string } {
  return { ok: false, error: errorMessage(e) }
}

// 安装/卸载/更新串行化，避免并发写 settings.json（用户仓库 extensions.ts 无 runSerializedInstall，
// 故在此内联一份等价队列）。
let installQueue: Promise<unknown> = Promise.resolve()

export function runSerializedPackageOp<T>(task: () => Promise<T>): Promise<T> {
  const next = installQueue.then(task, task)
  installQueue = next.then(() => undefined, () => undefined)
  return next
}

export function registerPackageHandlers(): void {
  // 适配器一键安装（上游 extensions.install）：按 adapterId 查适配器目录，用其 install.source
  // 在预览进程里跑 SDK 包管理器。插件中心「推荐适配」卡片的安装按钮走这里。
  registerHandlerWithSchema(
    'ipc:extensions.install',
    z.object({
      adapterId: z.string().min(1).max(200),
      scope: z.enum(['global', 'project']).optional(),
      workspaceId: z.string().max(4096).optional(),
    }),
    async (req) =>
      runSerializedPackageOp(async () => {
        await awaitWslVm()
        const cwd = req.workspaceId?.trim() || workerManager.cwd || configStore.get('currentProject') || process.cwd()
        const local = req.scope === 'project'
        if (local && !req.workspaceId?.trim() && !workerManager.cwd && !configStore.get('currentProject')) {
          return { ok: false, error: 'PACKAGE_NO_PROJECT' }
        }
        await prepareAdapterCatalog(cwd)
        const adapter = loadAdapterCatalog(cwd).adapters.find((item) => item.id === req.adapterId)
        const source = adapter?.install?.source?.trim()
        if (!adapter || !source) {
          return { ok: false, error: `ADAPTER_NO_INSTALL_SOURCE:${req.adapterId}` }
        }
        try {
          const agentDir = resolveActiveAgentDir()
          await sessionPreviewProcess.installExtensionPackage({ cwd, agentDir, source, local })
          invalidateExtensionProbeCache()
          invalidateAdapterCatalog()
          if (workerManager.isRunning) await workerManager.reloadResources().catch(() => {})
          return { ok: true, source }
        } catch (err: unknown) {
          return { ok: false, source, error: errorMessage(err) }
        }
      }),
  )

  registerHandlerWithSchema('ipc:packages.list', packageScopeSchema, async (req) => {
    try {
      const project = projectDir(req.workspaceId)
      const res = await run<{ packages?: unknown[]; projectTrusted?: boolean }>('list', req)
      return { ok: true, project, projectTrusted: res.projectTrusted === true, packages: res.packages ?? [] }
    } catch (e: unknown) {
      return { ...fail(e), packages: [] }
    }
  })

  registerHandlerWithSchema('ipc:packages.install', packageInstallSchema, async (req) =>
    runSerializedPackageOp(async () => {
      try {
        const res = await run<{ log?: string[] }>('install', { ...req, local: req.scope === 'project' })
        await afterPackagesChanged()
        return { ok: true, log: res.log ?? [] }
      } catch (e: unknown) {
        return fail(e)
      }
    }),
  )

  registerHandlerWithSchema('ipc:packages.remove', packageInstallSchema, async (req) =>
    runSerializedPackageOp(async () => {
      try {
        await run('remove', { ...req, local: req.scope === 'project' })
        await afterPackagesChanged()
        return { ok: true }
      } catch (e: unknown) {
        return fail(e)
      }
    }),
  )

  registerHandlerWithSchema('ipc:packages.update', packageUpdateSchema, async (req) =>
    runSerializedPackageOp(async () => {
      try {
        const res = await run<{ updated?: string[]; log?: string[] }>('update', req)
        if ((res.updated?.length ?? 0) > 0) await afterPackagesChanged()
        return { ok: true, updated: res.updated ?? [], log: res.log ?? [] }
      } catch (e: unknown) {
        return fail(e)
      }
    }),
  )

  registerHandlerWithSchema('ipc:packages.checkUpdates', packageScopeSchema, async (req) => {
    try {
      const res = await run<{ updates?: unknown[] }>('checkUpdates', req)
      return { ok: true, updates: res.updates ?? [] }
    } catch (e: unknown) {
      return { ...fail(e), updates: [] }
    }
  })

  registerHandlerWithSchema('ipc:packages.search', packageSearchSchema, async (req) => {
    try {
      // net.fetch 跟随系统代理，与应用内其他下载一致。
      const hits = await searchPiPackages(req.query, (url, init) => net.fetch(url, init))
      return { ok: true, packages: hits }
    } catch (e: unknown) {
      return { ...fail(e), packages: [] }
    }
  })

  registerHandlerWithSchema('ipc:models.refreshCatalog', packageScopeSchema, async (req) => {
    try {
      const res = await run<{ warnings?: string[] }>('refreshModels', req)
      // 活跃会话各自持有模型运行时：广播重载让新目录立刻生效。
      if (workerManager.isRunning) void workerManager.reloadModels().catch(() => undefined)
      return { ok: true, warnings: res.warnings ?? [] }
    } catch (e: unknown) {
      return fail(e)
    }
  })

  // 注：ipc:github.accountStatus 唯一注册点在 handlers/github.ts（含 E2E fixture 分支），
  // 此处不再重复注册——registerHandler 对重复通道静默覆盖，双注册会让行为依赖注册顺序。
}
