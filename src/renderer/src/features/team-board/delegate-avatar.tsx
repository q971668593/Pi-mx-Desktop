import { memo, useMemo } from 'react'

/**
 * 像素风机器人头像：借鉴 Google Agents 面板的成员花名册观感。
 * 同一个 runId 永远生成同一张脸（纯哈希，无随机源），颜色也稳定——
 * 用户扫一眼就能认出"还是上次那个研究员"。
 *
 * 结构：5×5 网格左右对称（只画左 3 列镜像出右 2 列），
 * 外加眼睛和触角，用 runId 哈希驱动，保证每个子代理长相各异。
 */

function hash32(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** 一组协调的机器人配色（机身/ accent），灵感来自参考图的粉绿蓝紫像素小人。 */
const PALETTES: Array<{ body: string; accent: string; bg: string }> = [
  { body: '#e879a8', accent: '#93335f', bg: '#3d2434' }, // 粉
  { body: '#7cc95f', accent: '#3f7a2e', bg: '#24381f' }, // 绿
  { body: '#6aa8e8', accent: '#2f5e96', bg: '#1f2c3d' }, // 蓝
  { body: '#b78ae8', accent: '#6c4296', bg: '#2d233d' }, // 紫
  { body: '#e8b45a', accent: '#96662a', bg: '#3d3123' }, // 橙
  { body: '#5fd4c9', accent: '#2a7f76', bg: '#1f3d38' }, // 青
  { body: '#e86a6a', accent: '#963131', bg: '#3d2222' }, // 红
  { body: '#a8c95f', accent: '#5e7a2e', bg: '#2e381f' }, // 黄绿
]

export const DelegateAvatar = memo(function DelegateAvatar({
  seed,
  size = 28,
  className,
}: {
  /** 一般用 runId——同一个子代理跨轮次、跨重启长相不变。 */
  seed: string
  size?: number
  className?: string
}) {
  const art = useMemo(() => {
    const h = hash32(seed || 'delegate')
    const palette = PALETTES[h % PALETTES.length]
    // 左 3 列 × 5 行的像素位（每列 5 bit），镜像成 5 列宽。
    const cols: number[] = []
    for (let c = 0; c < 3; c++) cols.push((h >>> (3 + c * 5)) & 0b11111)
    const eyesAt = 1 + ((h >>> 20) % 2) // 眼睛在第 1 或第 2 行
    const antenna = ((h >>> 22) & 1) === 1
    const antennaTip = palette.accent
    return { palette, cols, eyesAt, antenna, antennaTip }
  }, [seed])

  const { palette, cols, eyesAt, antenna, antennaTip } = art
  const px = 10 // 网格单元（viewBox 50×60）
  const cells: Array<{ x: number; y: number; eye: boolean }> = []
  for (let c = 0; c < 3; c++) {
    for (let r = 0; r < 5; r++) {
      if (!((cols[c] >>> r) & 1)) continue
      const eye = r === eyesAt
      cells.push({ x: c, y: r, eye })
      if (c < 2) cells.push({ x: 4 - c, y: r, eye }) // 镜像
      else if (c === 2) {
        // 中列不镜像，但眼睛要成对：中列有眼时只点一格太怪，干脆中列不做眼睛
      }
    }
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 50 64"
      className={className}
      role="img"
      aria-hidden
      style={{ imageRendering: 'pixelated', borderRadius: 6, background: palette.bg, flexShrink: 0 }}
    >
      {antenna && (
        <>
          <rect x={24} y={2} width={2} height={6} fill={palette.accent} />
          <rect x={21} y={0} width={8} height={4} fill={antennaTip} />
        </>
      )}
      {/* 机身：统一底色块 + 噪声像素做纹理 */}
      <rect x={5} y={8} width={40} height={50} rx={6} fill={palette.body} opacity={0.28} />
      {cells.map((cell, i) => (
        <rect
          key={i}
          x={5 + cell.x * px}
          y={8 + cell.y * px}
          width={px}
          height={px}
          fill={cell.eye ? '#ffffff' : palette.body}
        />
      ))}
      {/* 眼珠 */}
      {cells.filter((c) => c.eye).map((cell, i) => (
        <rect
          key={`p${i}`}
          x={5 + cell.x * px + 3}
          y={8 + cell.y * px + 3}
          width={4}
          height={4}
          fill={palette.accent}
        />
      ))}
    </svg>
  )
})
