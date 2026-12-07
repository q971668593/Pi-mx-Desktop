import { create } from 'zustand'

/**
 * 面板意图中转站（上游 worktrees/github 面板配套，简化移植版）。
 *
 * 用途：跨面板联动——worktrees 列表里点 PR 徽章时让 GitHub 面板聚焦该 PR，
 * 或外部入口一键展开 worktrees 面板的「新建」表单。
 *
 * 注意：上游版本还负责把右侧栏切到对应 panel（right-dock / 四栏工作台），
 * 用户仓库的右侧栏体系不同，面板切换挂载由集成者接入；本 store 只保存意图状态。
 */
interface PanelIntentState {
  /** GitHub 面板需要聚焦的 PR 号（null 表示无意图）。 */
  focusedPrNumber: number | null
  /** worktrees 面板「新建表单」展开信号（递增即触发一次展开）。 */
  openWorktreeCreateSignal: number
  /** 设置要聚焦的 PR 号；面板切换挂载由集成者在调用处完成。 */
  openGitHubPr: (prNumber: number | null) => void
  /** 请求展开 worktrees 面板的创建表单。 */
  openWorktreesPanel: (opts?: { expandCreate?: boolean }) => void
  /** GitHub 面板消费掉聚焦意图（避免重复触发）。 */
  consumeFocusedPr: () => void
}

export const usePanelIntentStore = create<PanelIntentState>((set) => ({
  focusedPrNumber: null,
  openWorktreeCreateSignal: 0,
  openGitHubPr: (prNumber) => {
    // TODO(集成者): 在这里追加「把右侧栏切到 github 面板」的挂载逻辑。
    set({ focusedPrNumber: prNumber })
  },
  openWorktreesPanel: (opts) => {
    if (opts?.expandCreate) {
      set((s) => ({ openWorktreeCreateSignal: s.openWorktreeCreateSignal + 1 }))
    }
    // TODO(集成者): 在这里追加「把右侧栏切到 worktrees 面板」的挂载逻辑。
  },
  consumeFocusedPr: () => set({ focusedPrNumber: null }),
}))
