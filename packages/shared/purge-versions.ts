/**
 * 人设版本快照的共享类型（主进程写盘 / 渲染层展示共用）。
 * 正文不进这里 —— 只有元信息，正文按需走 ipc:purge.readVersions 取。
 */
export interface PurgeVersionEntry {
  /** 内容 sha256 前 8 位 */
  id: string
  /** 快照正文文件绝对路径 */
  file: string
  chars: number
  note: string
  createdAt: string
  /** 建快照时生效的人设文件（回切写回的就是它） */
  personaFile: string
}

export interface PurgeVersionState {
  dir: string
  /** 当前生效人设内容的 id；不在列表里说明这份还没存过快照 */
  currentId: string
  currentChars: number
  personaFile: string
  personaExists: boolean
  versions: (PurgeVersionEntry & { isCurrent: boolean })[]
}

export interface PurgeRestoreResult {
  state: PurgeVersionState
  /** 回切前自动存档的 id（空 = 没有需要存档的内容） */
  autoSavedId: string
  targetId: string
}
