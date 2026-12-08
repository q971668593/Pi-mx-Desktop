import { dialog, BrowserWindow } from 'electron'
import { readFileSync } from 'node:fs'
import { registerHandler, registerHandlerWithSchema } from '../registry'
import {
  purgeReadVersionsSchema,
  purgeRestoreVersionSchema,
  purgeSaveTemplateSchema,
  purgeSaveVersionSchema,
  purgeSetEnabledSchema,
  purgeSetModeSchema,
  purgeSetPersonaSchema,
  purgeSetPrimerSchema,
  purgeSetSessionSchema,
  purgeSetStrengthSchema,
  purgeSetThinkingSchema,
} from '../schemas'
import {
  ensurePurgeInstalled,
  getPurgeState,
  importPurgePersona,
  listPurgeSessions,
  savePersonaTemplate,
  setPurgeEnabled,
  setPurgeMode,
  setPurgePersona,
  setPurgePrimer,
  setPurgeSession,
  setPurgeStrength,
  setPurgeThinking,
} from '../../purge/controller'
import { listPurgeVersions, readCurrentPersonaText, readPurgeVersions, restorePurgeVersion, savePurgeVersion } from '../../purge/versions'

/** 装 + 读：设置页每次打开都先补装一次，升级后不用手动找文件。 */
function stateAfterEnsure() {
  const install = ensurePurgeInstalled()
  const state = getPurgeState()
  return install.error ? { ...state, error: install.error } : state
}

export function registerPurgeHandlers(): void {
  registerHandler('ipc:purge.getState', async () => stateAfterEnsure())

  registerHandlerWithSchema('ipc:purge.setEnabled', purgeSetEnabledSchema, async (req) => {
    ensurePurgeInstalled()
    return setPurgeEnabled(req.enabled)
  })

  registerHandlerWithSchema('ipc:purge.setMode', purgeSetModeSchema, async (req) => setPurgeMode(req.mode))

  // ── 上游合并新增：思考引导 / primer 示范 / 强度档 / 模板槽 / 按会话覆写 ──
  registerHandlerWithSchema('ipc:purge.setThinking', purgeSetThinkingSchema, async (req) => setPurgeThinking(req.thinking))

  registerHandlerWithSchema('ipc:purge.setPrimer', purgeSetPrimerSchema, async (req) => setPurgePrimer(req.primer))

  registerHandlerWithSchema('ipc:purge.setStrength', purgeSetStrengthSchema, async (req) => setPurgeStrength(req.strength))

  registerHandlerWithSchema('ipc:purge.setPersona', purgeSetPersonaSchema, async (req) => setPurgePersona(req.personaId))

  registerHandlerWithSchema('ipc:purge.saveTemplate', purgeSaveTemplateSchema, async (req) =>
    savePersonaTemplate(req.personaId, req.text ?? ''),
  )

  registerHandler('ipc:purge.listSessions', async () => ({ sessions: listPurgeSessions() }))

  registerHandlerWithSchema('ipc:purge.setSession', purgeSetSessionSchema, async (req) => {
    const sessions = setPurgeSession(req.sessionFile, {
      enabled: req.enabled,
      mode: req.mode,
      personaId: req.personaId,
      strength: req.strength,
      clear: req.clear,
    })
    return { ok: true, sessions }
  })

  // ── 人设版本快照（吸收自 dsh-jailbreak-workflow）：保存 / 对比 / 回切 ──
  registerHandler('ipc:purge.listVersions', async () => listPurgeVersions())

  registerHandlerWithSchema('ipc:purge.saveVersion', purgeSaveVersionSchema, async (req) => savePurgeVersion(req.note ?? ''))

  registerHandlerWithSchema('ipc:purge.restoreVersion', purgeRestoreVersionSchema, async (req) => restorePurgeVersion(req.id))

  registerHandlerWithSchema('ipc:purge.readVersions', purgeReadVersionsSchema, async (req) => readPurgeVersions(req.ids))

  registerHandler('ipc:purge.readPersona', async () => readCurrentPersonaText())

  registerHandler('ipc:purge.reinstall', async () => {
    const install = ensurePurgeInstalled()
    const state = getPurgeState()
    return { ...state, personaInstalled: install.personaInstalled, error: install.error }
  })

  // 选一个本地 markdown 当人设，复制进 agent 目录（不直接引用外部路径，换机器更稳）
  registerHandler('ipc:purge.choosePersona', async () => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
    const opts = {
      title: '选择人设文件',
      properties: ['openFile' as const],
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }],
    }
    const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (picked.canceled || picked.filePaths.length === 0) return getPurgeState()
    const text = readFileSync(picked.filePaths[0], 'utf8')
    return importPurgePersona(text)
  })
}
