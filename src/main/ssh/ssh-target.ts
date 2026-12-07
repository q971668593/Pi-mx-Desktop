/**
 * SSH 伪发行版标识工具。
 *
 * `packages/shared/wsl-path.ts` 已完成 ssh@ 前缀接线（移植报告 §4.2），
 * 本文件按上游移植计划改为 re-export 转发，保留文件名以便既有引用不动。
 * `sshPathToWindows` 是 main 层 SSH 特有的便捷转换（不映射 /mnt/x），
 * shared 层无对应导出，故在此保留本地实现。
 */

export { SSH_DISTRO_PREFIX, isSshDistro, sshDistroHost, toSshDistro, isSshWindowsPath } from '@shared/wsl-path'

/**
 * 把远程 Linux 绝对路径转换为 Windows 侧的工作区表示：
 *   `/home/u/x` + ssh@host -> `\\wsl.localhost\ssh@host\home\u\x`
 * 与上游 wslPathToWindows 对 SSH 发行版的处理一致（/mnt/x 不做驱动器映射）。
 */
export function sshPathToWindows(distro: string, posixPath: string | null | undefined): string {
  const p = (posixPath || '').trim()
  if (!p) return ''
  const n = p.replace(/\\/g, '/')
  // 已是 Windows 盘符或 wsl UNC 形式时原样返回
  if (/^[a-zA-Z]:\//.test(n)) return posixPath!
  const lowered = n.replace(/^\/+/, '').toLowerCase()
  if (lowered.startsWith('wsl.localhost/') || lowered.startsWith('wsl$/')) return posixPath!
  const body = n.replace(/^\/+/, '').split('/').filter(Boolean).join('\\')
  if (!body) return `\\\\wsl.localhost\\${distro}`
  return `\\\\wsl.localhost\\${distro}\\${body}`
}
