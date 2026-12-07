import { lazy, memo, Suspense } from 'react'
import { peekComponentName, peekItemCount } from './protocol'
import { skeletonKindFor, UIBlockSkeleton } from './skeleton'
import './ui-blocks-base.css'

const UIBlockRuntime = lazy(() => import('./runtime'))

/**
 * Entry point used by the Markdown renderer. Parser, components and their CSS live in a lazy
 * chunk, so conversations without pi-ui blocks never download or evaluate them.
 */
// memo：已落定的块在后续正文继续流式时不再重复渲染（对齐上游 0.8.x）
// inCanvas：画布 surface 内复用块渲染时传入（本仓库并行开发中的 features/canvas 会传 true）；
// 未提供画布内改动行为，仅透传保持接口兼容。
export const UIBlockHost = memo(function UIBlockHost({
  raw,
  streaming,
  inCanvas = false,
}: {
  raw: string
  streaming: boolean
  inCanvas?: boolean
}) {
  return (
    <Suspense
      fallback={<UIBlockSkeleton kind={skeletonKindFor(peekComponentName(raw))} items={peekItemCount(raw)} />}
    >
      <UIBlockRuntime raw={raw} streaming={streaming} inCanvas={inCanvas} />
    </Suspense>
  )
})
