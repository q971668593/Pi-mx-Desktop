import { app } from 'electron'
import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { resolveActiveAgentDir } from './agent-dir'
import { readPiAgentGlobalSettingsFromDisk } from './pi-agent-settings-read'
import { resolveActiveSdkRoot } from './sdk-loader'

/**
 * 一次性的模型调用（不进会话、不加载工具、不落盘）。
 *
 * 用的就是应用内置的那套 SDK：`--print --no-session --no-tools`，问完即退。
 * 教训档案的「值不值得留」判断和「总结成规则」都走这里，
 * 所以既不会打断当前对话，也不会往用户的会话文件里塞东西。
 */
function sdkCliPath(): { cli: string | null; error?: string } {
  try {
    const root = resolveActiveSdkRoot(app.getPath('userData'))
    if (!root) return { cli: null, error: 'sdk_root_missing' }
    const candidates = [join(root, 'dist', 'bundle', 'cli.js'), join(root, 'dist', 'cli.js')]
    for (const candidate of candidates) {
      if (existsSync(candidate)) return { cli: candidate }
    }
    // 报错里带上找过的路径，否则日志里只看到 sdk_cli_missing 无从下手。
    return { cli: null, error: `sdk_cli_missing:${candidates.join('|')}` }
  } catch (error) {
    return { cli: null, error: `sdk_cli_missing:${error instanceof Error ? error.message : String(error)}` }
  }
}

/**
 * 并发闸门：判断/总结都只该是「顺手的一次调用」，不能把内置模型打满。
 * 超过上限直接返回 busy，调用方会把它当成软失败（条目留在待确认里）。
 */
const MAX_CONCURRENT_ONE_SHOTS = 2
let inFlightOneShots = 0

/** WSL 模式下 agent 目录是 UNC 形式（//wsl.localhost/...），spawn 同进程可执行文件必失败。 */
function isWslAgentDir(dir: string): boolean {
  return /^(\\\\|\/\/)wsl/i.test(dir) || /^\/mnt\/[a-z]\//i.test(dir)
}

/** 没指定模型时用 agent 设置里的默认模型。 */
export function defaultOneShotModel(): string | undefined {
  try {
    const settings = readPiAgentGlobalSettingsFromDisk()
    const provider = typeof settings?.defaultProvider === 'string' ? settings.defaultProvider : ''
    const model = typeof settings?.defaultModel === 'string' ? settings.defaultModel : ''
    if (!provider || !model) return undefined
    return model.startsWith(`${provider}/`) ? model : `${provider}/${model}`
  } catch {
    return undefined
  }
}

export function runOneShotModel(input: {
  systemPrompt: string
  prompt: string
  model?: string
  timeoutMs?: number
}): Promise<{ ok: boolean; text: string; model?: string; error?: string }> {
  const resolved = sdkCliPath()
  const cli = resolved.cli
  const model = input.model?.trim() || defaultOneShotModel()
  if (!cli) return Promise.resolve({ ok: false, text: '', error: resolved.error || 'sdk_cli_missing' })
  if (!model) return Promise.resolve({ ok: false, text: '', error: 'no_model' })
  const agentDir = resolveActiveAgentDir()
  if (isWslAgentDir(agentDir)) {
    // 宁可明说「不支持」也不要每次静默等 60s 超时。
    return Promise.resolve({ ok: false, text: '', error: 'wsl_unsupported' })
  }
  if (inFlightOneShots >= MAX_CONCURRENT_ONE_SHOTS) {
    return Promise.resolve({ ok: false, text: '', error: 'busy' })
  }
  inFlightOneShots += 1
  const args = [
    cli,
    '--print',
    '--no-session',
    '--no-tools',
    '--no-extensions',
    '--no-mcp',
    '--no-skills',
    '--no-prompt-templates',
    '--no-context-files',
    '--model',
    model,
    '--system-prompt',
    input.systemPrompt,
    input.prompt,
  ]
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(process.execPath, args, {
        cwd: agentDir,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PI_CODING_AGENT_DIR: agentDir, NO_COLOR: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      // spawn 同步抛（cwd 非法、stdio 失败等）：Promise 执行器抛异常会变成 reject，
      // 调用方按 resolve 写的会直接上抛。显式收敛成软失败，并把计数器还回去，
      // 否则攒两次就永久 busy。
      inFlightOneShots = Math.max(0, inFlightOneShots - 1)
      resolve({ ok: false, text: '', error: error instanceof Error ? error.message : String(error) })
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (result: { ok: boolean; text: string; error?: string }) => {
      if (settled) return
      settled = true
      inFlightOneShots = Math.max(0, inFlightOneShots - 1)
      clearTimeout(timer)
      try { child.kill() } catch { /* already gone */ }
      resolve({ ...result, model })
    }
    const timer = setTimeout(() => finish({ ok: false, text: stdout, error: 'timeout' }), input.timeoutMs ?? 60_000)
    // stdio 失败时 stdout/stderr 可能为 null：直接收敛成软失败，别抛 TypeError 让计数器泄漏。
    if (!child.stdout || !child.stderr) {
      finish({ ok: false, text: '', error: 'stdio_unavailable' })
      return
    }
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
    child.once('error', (error) => finish({ ok: false, text: '', error: error.message }))
    child.once('close', (code) => {
      if (code === 0 && stdout.trim()) finish({ ok: true, text: stdout.trim() })
      else {
        // 非 0 退出时把 argv 里的关键信息和 agentDir 一起带上，现场可查。
        const detail = (stderr || '').trim() || 'no stderr'
        finish({
          ok: false,
          text: stdout.trim(),
          error: `exit ${code ?? 'unknown'} · model=${model} · agentDir=${agentDir} · ${detail}`.slice(0, 500),
        })
      }
    })
  })
}

export type LessonVerdict = {
  /** 值不值得留下。 */
  worth: boolean
  polarity: 'negative' | 'positive'
  category: string
  reason: string
  /** 直接可用的规则草稿；worth=false 时为空。 */
  rule: string
  model?: string
  judgedAt: number
  /** 判断失败（没模型/超时/输出解析不了）时保留原因。 */
  error?: string
}

/**
 * 入库前的本地硬闸门：不花模型钱，直接拦掉明显不值得留的。
 *
 * 用户要的是“宁缺毋滥”：只有两种能留——
 * 1) 能写成全局规则、跨任务复用的；2) 严重踩到雷点的。
 * 一次性业务细节、密钥、纯情绪、模糊审美，模型还没跑就直接判掉，
 * 避免 pending 区被灌满，也避免模型“热心肠”硬提炼。
 */
const SECRET_PATTERNS: RegExp[] = [
  /gh[pousr]_[A-Za-z0-9_]{10,}/,
  /github_pat_[A-Za-z0-9_]{10,}/,
  /sk-[A-Za-z0-9]{10,}/,
  /xox[bpas]-[A-Za-z0-9-]+/,
  /AKIA[0-9A-Z]{16}/,
  /api[_-]?key\s*[:=]\s*['"]?[^\s'"]{8,}/i,
  /token\s*[:=]\s*['"]?[^\s'"]{8,}/i,
]

export function containsSecret(text: string): boolean {
  const value = String(text || '')
  return SECRET_PATTERNS.some((re) => re.test(value))
}

/** 存盘前打码：密钥只留前 4 位，其余变 ***，避免档案变成泄漏库。 */
export function redactSecrets(text: string): string {
  let out = String(text || '')
  out = out.replace(/(gh[pousr]_[A-Za-z0-9_]{10,})/g, (m) => `${m.slice(0, 4)}***已打码`)
  out = out.replace(/(github_pat_[A-Za-z0-9_]{10,})/g, (m) => `${m.slice(0, 4)}***已打码`)
  out = out.replace(/(sk-[A-Za-z0-9]{10,})/g, (m) => `${m.slice(0, 5)}***已打码`)
  return out
}

const THUNDER_MARKERS = [
  '雷点', '红线', '底线', '原则问题', '绝对不', '绝对不行', '绝对不要',
  '永远不要', '永远别', '再也不要', '最反感', '触犯', '触碰', '零容忍',
  '删库', '丢数据', '泄露', '泄漏', '覆盖我的', '删我的',
]

/** 用户明确标记为雷点/红线/绝对不允许的，一律留下，不走“是否复用”判断。 */
export function isThunderPoint(text: string): boolean {
  const value = String(text || '')
  return THUNDER_MARKERS.some((mark) => value.includes(mark))
}

/**
 * 本地预判：返回非 null 表示结论明确，不用再花模型。
 * - 密钥 → 直接丢（安全第一）；
 * - 雷点 → 直接留；
 * - 太短且没有动作指令 → 直接丢（“太丑了”三个字沉淀不出规则）。
 */
export function preJudgeLesson(text: string): Omit<LessonVerdict, 'judgedAt' | 'model'> | null {
  const value = String(text || '').trim()
  if (!value) return null
  if (containsSecret(value)) {
    return {
      worth: false,
      polarity: 'negative',
      category: '其他',
      reason: '含密钥/令牌等敏感信息，不留存；请走环境变量，不要贴原文',
      rule: '',
    }
  }
  if (isThunderPoint(value)) {
    return {
      worth: true,
      polarity: 'negative',
      category: '雷点',
      reason: '用户明确标记为雷点/红线，直接留存',
      rule: value.slice(0, 60),
    }
  }
  // 十个字以内的纯情绪（“太丑了”“不行”“服了”）没有可执行信息，留了也是噪声。
  // 但带明确动作的短句（“重做”“回滚”“别动 schema”）不在此列。
  const hasAction = /(重做|重写|回滚|撤销|别|不要|禁止|必须|应该|记得|务必)/.test(value)
  if (value.length < 10 && !hasAction) {
    return {
      worth: false,
      polarity: 'negative',
      category: '其他',
      reason: '太短且无明确动作要求，沉淀不出可复用规则',
      rule: '',
    }
  }
  return null
}

const JUDGE_SYSTEM_PROMPT = [
  '你是「工作习惯档案员」，负责判断一条用户反馈值不值得沉淀成长期规则。',
  '标准极严：宁缺毋滥。只有两种能留：',
  'A) 能写成全局规则的：去掉项目专有名词（具体文件名/APK包名/token/页面名）后，依然成立、未来任务能复用，可执行动作（必须/不要/先…再…）；',
  'B) 严重雷点：用户说雷点/红线/底线/绝对不允许/永远不要，或涉及删数据、丢文件、泄露密钥、擅自覆盖/删除用户文件。',
  '以下一律判 worth=false：',
  '1) 一次性业务细节：某次打包/APK/发版、某个具体页面/转盘/帆布单、某次报错堆栈、只针对当前项目的指点；',
  '2) 纯情绪或模糊审美：只有“太丑/不行/服了/无语”而无具体可执行标准（什么样的算丑、改成什么样）；',
  '3) 单次 bug 纠正：修完即了，没有跨任务的 general 原则；',
  '4) 含密钥/令牌原文的（token/key/password）：安全原因不留；',
  '5) 与已有规则重复的。',
  '能归到「雷点|流程纪律|交付质量|沟通方式|用户偏好」其中一类才算有价值；审美类只有给出明确可执行标准才算用户偏好，否则判 false。',
  '只输出一行 JSON，不要解释、不要代码块：',
  '{"worth":true|false,"polarity":"negative"|"positive","category":"雷点|用户偏好|流程纪律|交付质量|沟通方式|其他","reason":"一句话理由","rule":"worth 为 true 时给可直接写进规则的祈使句（不超过 60 字，去掉项目专有名词）否则空字符串"}',
].join('\n')

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const text = String(raw || '').trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
  } catch {
    return null
  }
}

export async function judgeLessonWithModel(input: {
  text: string
  context?: string
  model?: string
  timeoutMs?: number
}): Promise<LessonVerdict> {
  // 本地硬闸门先行：密钥/雷点/超短情绪句不用花模型钱，结果也更稳定。
  const pre = preJudgeLesson(input.text)
  if (pre) {
    return { ...pre, judgedAt: Date.now() }
  }
  const prompt = [
    '用户刚说（可能是批评、驳回或纠正）：',
    input.text.slice(0, 4000),
    input.context ? `\n相关上下文：${input.context.slice(0, 800)}` : '',
    '\n按系统提示的格式只回一行 JSON。',
  ].join('\n')
  const result = await runOneShotModel({
    systemPrompt: JUDGE_SYSTEM_PROMPT,
    prompt,
    model: input.model,
    timeoutMs: input.timeoutMs ?? 60_000,
  })
  const judgedAt = Date.now()
  const parsed = result.ok ? parseJsonObject(result.text) : null
  if (!parsed) {
    return {
      worth: false,
      polarity: 'negative',
      category: '其他',
      reason: '',
      rule: '',
      model: result.model,
      judgedAt,
      error: result.error || 'unparsable',
    }
  }
  const worth = parsed.worth === true || parsed.worth === 'true'
  return {
    worth,
    polarity: parsed.polarity === 'positive' ? 'positive' : 'negative',
    category: String(parsed.category || '其他').slice(0, 20),
    reason: String(parsed.reason || '').slice(0, 300),
    rule: worth ? String(parsed.rule || '').slice(0, 300) : '',
    model: result.model,
    judgedAt,
  }
}

export type LessonSummaryResult = {
  ok: boolean
  title: string
  body: string
  polarity: 'negative' | 'positive'
  model?: string
  error?: string
}

const SUMMARY_SYSTEM_PROMPT = [
  '你是「工作习惯编辑」，把用户攒下的零散反馈归纳成能直接写进系统提示词的规则。',
  '要求：',
  '1. 合并同类项，去掉重复和情绪化表述，最多 8 条；',
  '2. 每条以「必须/不要/先…再…」这类祈使句开头，一条一句，具体可执行；',
  '3. 不要编造用户没说过的事，不要输出寒暄。',
  '只输出一行 JSON，不要代码块：',
  '{"title":"规则标题（不超过 16 字）","polarity":"negative|positive","body":"1. …\\n2. …"}',
  'polarity：以「不要/禁止」为主的填 negative，以「应该/必须」为主的填 positive。',
].join('\n')

/** 把留下的教训（+ 用户临时补充的要求）总结成一条规则。 */
export async function summarizeLessonsWithModel(input: {
  lessons: string[]
  instruction?: string
  model?: string
  timeoutMs?: number
}): Promise<LessonSummaryResult> {
  const material = input.lessons.length
    ? input.lessons.map((text, index) => `${index + 1}. ${text}`).join('\n')
    : '（没有素材）'
  const prompt = [
    '零散反馈：',
    material.slice(0, 12_000),
    input.instruction?.trim() ? `\n用户这次额外补充的要求：${input.instruction.trim().slice(0, 2000)}` : '',
    '\n按系统提示的格式只回一行 JSON。',
  ].join('\n')
  const result = await runOneShotModel({
    systemPrompt: SUMMARY_SYSTEM_PROMPT,
    prompt,
    model: input.model,
    timeoutMs: input.timeoutMs ?? 90_000,
  })
  const parsed = result.ok ? parseJsonObject(result.text) : null
  if (!parsed) {
    return {
      ok: false,
      title: '',
      body: '',
      polarity: 'negative',
      model: result.model,
      error: result.error || 'unparsable',
    }
  }
  return {
    ok: true,
    title: String(parsed.title || '工作习惯规则').slice(0, 60),
    body: String(parsed.body || '').slice(0, 4000),
    polarity: parsed.polarity === 'positive' ? 'positive' : 'negative',
    model: result.model,
  }
}
