// pi-ui 块运行时（与上游 v0.8.x 对齐的移植版）：
// - 静态块：沿用注册表 + schema 校验，保持原有的卡片/表格/图表渲染链路；
// - Live 块（panel / 带 state/computed/children）：交给 live/ 渲染引擎逐节点流式上屏。
// 说明：上游在块底部提供「在画布中打开」按钮，依赖 features/canvas 与 right-dock；
// 本仓库尚无画布体系，移植时移除该入口（见交付报告的未完成事项）。
import { Component, memo, useMemo, useState, type CSSProperties, type ErrorInfo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { parseBlockSource, type BlockSource } from './engine'
import { claimEntryAnimation, contentHash } from './block-state'
import { LiveBlock } from './live/live-block'
import { peekComponentName, peekItemCount } from './protocol'
import { UI_BLOCK_REGISTRY } from './registry'
import { validate, type Issue } from './schema'
import { skeletonKindFor, UIBlockSkeleton } from './skeleton'
import './ui-blocks.css'

// inCanvas：标记块正处于画布 surface 中（上游用它隐藏「在画布中打开」按钮；本仓库暂不影响行为）
const UIBlockRuntime = memo(function UIBlockRuntime({
  raw,
  streaming,
  inCanvas: _inCanvas = false,
}: {
  raw: string
  streaming: boolean
  inCanvas?: boolean
}) {
  const parsed = useMemo(() => parseBlockSource(raw, streaming), [raw, streaming])
  if (parsed.status === 'incomplete') {
    // 流式期间 JSON 尚未闭合：先挂骨架屏，避免频繁 JSON.parse 抛错
    return <UIBlockSkeleton kind={skeletonKindFor(peekComponentName(raw))} items={peekItemCount(raw)} />
  }
  if (parsed.status === 'invalid') {
    return <UIBlockFallback raw={raw} reason="invalid" detail={parsed.message} />
  }
  return <ResolvedBlock block={parsed.block} raw={raw} streaming={streaming} />
})

export default UIBlockRuntime

function ResolvedBlock({ block, raw, streaming }: { block: BlockSource; raw: string; streaming: boolean }) {
  // 块身份：有 id 用 id，否则按内容哈希；保证同一块跨挂载保留交互状态
  const blockKey = useMemo(
    () => (block.id ? `${block.component}:${block.id}` : `${block.component}:${contentHash(raw)}`),
    [block.component, block.id, raw],
  )

  // Live 块（panel/state/computed/children）按节点流式立即渲染
  if (block.live) {
    return (
      <UIBlockBoundary raw={raw}>
        <div className="uib-root group/uib" data-component={block.component}>
          <LiveBlock block={block} blockKey={blockKey} streaming={streaming} />
        </div>
      </UIBlockBoundary>
    )
  }

  if (!block.root.closed) {
    if (!streaming) {
      return <UIBlockFallback raw={raw} reason="invalid" detail="incomplete JSON" />
    }
    return <UIBlockSkeleton kind={skeletonKindFor(block.component)} items={peekItemCount(raw)} />
  }

  return <StaticResolvedBlock block={block} blockKey={blockKey} raw={raw} streaming={streaming} />
}

function StaticResolvedBlock({
  block,
  blockKey,
  raw,
  streaming,
}: {
  block: BlockSource
  blockKey: string
  raw: string
  streaming: boolean
}) {
  const definition = UI_BLOCK_REGISTRY.get(block.component)
  const result = useMemo(
    () => (definition ? validate(definition.schema, block.root.props) : null),
    [definition, block.root.props],
  )
  const [entry] = useState(() => claimEntryAnimation(blockKey, streaming))

  if (!definition) return <UIBlockFallback raw={raw} reason="unknown" detail={block.component} />
  if (!result || !result.ok) {
    return <UIBlockFallback raw={raw} reason="invalid" detail={formatIssues(result?.issues ?? [])} />
  }
  const Rendered = definition.Component
  return (
    <UIBlockBoundary raw={raw}>
      <div
        className="uib-root group/uib"
        data-component={block.component}
        style={
          entry.animate && entry.elapsed > 0
            ? ({ '--uib-elapsed': `${Math.round(entry.elapsed)}ms` } as CSSProperties)
            : undefined
        }
      >
        <Rendered props={result.value} blockKey={blockKey} animate={entry.animate} />
      </div>
    </UIBlockBoundary>
  )
}

function formatIssues(issues: Issue[]): string {
  const head = issues.slice(0, 3).map((issue) => `${issue.path.replace(/^\$\.?/, '') || 'props'}: ${issue.message}`)
  return issues.length > 3 ? `${head.join('; ')} (+${issues.length - 3})` : head.join('; ')
}

export function UIBlockFallback({
  raw,
  reason,
  detail,
}: {
  raw: string
  reason: 'invalid' | 'unknown' | 'crashed'
  detail?: string
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <div className="uib-frame uib-fallback" role="note">
      <div className="uib-fallback-head">
        <span className="uib-fallback-dot" aria-hidden />
        <span className="uib-fallback-text">
          {t(`timeline:uiBlock.fallback.${reason}`)}
          {detail ? <span className="uib-fallback-detail"> · {detail}</span> : null}
        </span>
        <button type="button" className="uib-btn uib-btn-quiet" onClick={() => setOpen((value) => !value)}>
          {open ? t('timeline:uiBlock.hideSource') : t('timeline:uiBlock.showSource')}
        </button>
      </div>
      {open ? <pre className="uib-fallback-source">{raw.trim()}</pre> : null}
    </div>
  )
}

class UIBlockBoundary extends Component<{ raw: string; children: ReactNode }, { failed: boolean; message?: string }> {
  state: { failed: boolean; message?: string } = { failed: false }

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, message: error instanceof Error ? error.message : String(error) }
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.warn('[pi-ui] block render failed', error, info.componentStack)
  }

  render() {
    if (this.state.failed) {
      return <UIBlockFallback raw={this.props.raw} reason="crashed" detail={this.state.message} />
    }
    return this.props.children
  }
}
