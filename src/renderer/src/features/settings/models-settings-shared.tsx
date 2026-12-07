import i18n from '@renderer/lib/i18n'
import { cn } from '@renderer/lib/utils'
import type { PiModelsConfigPayload } from '@shared/ipc-contract'
import {
  buildModelEntryFromUpstream,
  resolveUpstreamModelSpec,
  type UpstreamCatalogSnapshot,
} from '@shared/models-dev-catalog-core'
import type { ProviderPreset } from '@renderer/features/settings/model-provider-presets'
import type { LocalModelEntry } from '@renderer/features/settings/model-entry-editor'

export const API_OPTS = [
  { v: 'openai-completions', l: 'OpenAI Chat Completions' },
  { v: 'openai-responses', l: 'OpenAI Responses' },
  { v: 'anthropic-messages', l: 'Anthropic Messages' },
  { v: 'google-generative-ai', l: 'Google Generative AI' },
] as const

export { btnDanger, btnOutline, btnPrimary, inputCls, selectCls } from './settings-controls'

export function cloneConfig(c: PiModelsConfigPayload): PiModelsConfigPayload {
  return JSON.parse(JSON.stringify(c)) as PiModelsConfigPayload
}

export function configEqual(a: PiModelsConfigPayload | null, b: PiModelsConfigPayload | null): boolean {
  if (!a || !b) return a === b
  return JSON.stringify(a) === JSON.stringify(b)
}

export function maskApiKey(key?: string): string {
  if (!key) return i18n.t('settings:models.notConfigured')
  if (key.startsWith('$')) return key
  if (key.startsWith('!')) return '!command'
  if (key.length <= 8) return '••••••••'
  return `${key.slice(0, 4)}…${key.slice(-2)}`
}

export function ProviderAvatar({ preset, label }: { preset?: ProviderPreset; label: string }) {
  return (
    <span
      className={cn(
        'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold text-white shadow-sm transition-transform duration-motion-fast ease-motion-ease',
        preset?.accentClass ?? 'bg-muted-foreground/40',
      )}
      title={label}
    >
      {label.slice(0, 2).toUpperCase()}
    </span>
  )
}

/**
 * Entry for a model that is not in the config yet.
 *
 * `reasoning` is a guess from the id, because a provider's `/v1/models` listing carries
 * no capability flags. Match on the model-name part only (after the last `/`), so a
 * vendor prefix like `opendesign/deepseek-…` still matches on `deepseek`.
 *
 * A false negative is the expensive direction: the SDK reads `definition.reasoning ?? false`,
 * so a model left without `reasoning: true` is treated as non-reasoning and every thinking
 * level is clamped to `off`. A false positive only costs an extra toggle in the model entry
 * editor, so the patterns stay generous. Whatever is already written in models.json wins
 * over this guess (see `mergeModelWithRetained`), and the per-model thinking binding pins
 * the level the session actually uses.
 */
/**
 * 新增模型的默认条目：命中 models.dev 上游目录时直接带齐名称/上下文/输出上限/定价/思考档位；
 * 未命中（离线或未知模型）退回原有的启发式猜测——宁可多猜 reasoning，漏猜的代价更高
 * （SDK 会把它当非思考模型，所有档位钳到 off）。
 */
export function defaultModelEntry(
  id: string,
  opts?: {
    catalog?: UpstreamCatalogSnapshot | null
    providerId?: string
    baseUrl?: string
  },
): LocalModelEntry {
  const spec = resolveUpstreamModelSpec(opts?.catalog, id, {
    providerId: opts?.providerId,
    baseUrl: opts?.baseUrl,
  })
  if (spec) return buildModelEntryFromUpstream(id, spec)
  const name = id.split('/').pop() || id
  const guessReasoning = /(o\d|gpt-5|gpt-6|claude-(opus|sonnet)|deepseek|reasoner|\br1\b|qwq|glm|minimax|gpt-oss)/i.test(name)
  const guessVision = /(vision|gpt-4o|gpt-5|gpt-6|gemini|claude-3|image)/i.test(name)
  return {
    id,
    name: id,
    reasoning: guessReasoning || undefined,
    input: guessVision ? ['text', 'image'] : ['text'],
    ...(guessReasoning ? { thinkingLevelMap: { xhigh: 'xhigh', max: 'max' } } : {}),
  }
}

/** 上下文窗口紧凑格式化：128000 → 128K，1000000 → 1M */
export function formatContextK(n: number | undefined): string {
  if (!n || !Number.isFinite(n)) return ''
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 1000) return `${Math.round(n / 1000)}K`
  return String(n)
}

/** 每百万 token 价格紧凑展示：`$0.15/$0.60`（输入/输出） */
export function formatShortPrice(cost?: { input?: number; output?: number }): string {
  if (!cost) return ''
  const hasIn = typeof cost.input === 'number'
  const hasOut = typeof cost.output === 'number'
  if (!hasIn && !hasOut) return ''
  const fmt = (v?: number) => (typeof v === 'number' ? `$${Number(v.toFixed(3))}` : '—')
  return `${fmt(cost.input)}/${fmt(cost.output)}`
}