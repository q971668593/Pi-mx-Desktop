// 会话置顶小图钉（移植适配层）。
//
// 上游位于 lib/pinned-sessions.tsx（与会话置顶体系同文件）；用户仓库没有该模块。
// 画布只用得到这个纯 SVG 图标，与置顶业务逻辑无关，因此抽成画布本地组件。
export function SessionPinGlyph({
  className = 'h-3 w-3',
  filled = false,
}: {
  className?: string
  filled?: boolean
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d="M9.8 2.4 13.6 6.2 12.2 7.6 10.6 7 7.6 10 8.2 11.6 6.8 13 4.6 10.8 2 14l3.2-2.6L3 9.2 4.4 7.8 6 8.4 9 5.4 8.4 3.8Z" />
    </svg>
  )
}
