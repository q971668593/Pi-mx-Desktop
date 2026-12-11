import { registerDialogHandlers } from './ipc/handlers/dialog'
import { registerWorkspaceFsHandlers } from './ipc/handlers/workspace-fs'
import { registerWorkspaceHandlers } from './ipc/handlers/workspace'
import { registerSessionHandlers } from './ipc/handlers/session'
import { registerPromptHandlers } from './ipc/handlers/prompt'
import { registerSessionGoalHandlers } from './ipc/handlers/session-goal'
import { registerPromptInjectHandlers } from './ipc/handlers/prompt-inject'
import { registerSettingsHandlers } from './ipc/handlers/settings'
import { registerWindowControlHandlers } from './ipc/handlers/window-controls'
import { registerTerminalHandlers } from './ipc/handlers/terminal'
import { registerUsageHandlers } from './ipc/handlers/usage'
import { registerGitBranchHandlers } from './ipc/handlers/git-branches'
import { registerGitBoardHandlers } from './ipc/handlers/git-board'
import { registerBackgroundHandlers } from './ipc/handlers/background'
import { registerModelRuntimeHandlers } from './ipc/handlers/model-runtime'
import { registerModelAuthHandlers } from './ipc/handlers/model-auth'
import { registerExtensionHandlers } from './ipc/handlers/extensions'
import { registerExtensionUiHandlers } from './ipc/handlers/extension-ui'
import { registerAdapterPanelHandlers } from './ipc/handlers/adapter-panels'
import { registerSkillsResourceHandlers } from './ipc/handlers/skills-resources'
import { registerReviewHandlers } from './ipc/handlers/review'
import { registerCommandsSlashHandlers } from './ipc/handlers/commands-slash'
import { registerPiSdkHandlers } from './ipc/handlers/pi-sdk'
import { registerRuntimeOnboardingHandlers } from './ipc/handlers/runtime-onboarding'
import { registerWslHandlers } from './ipc/handlers/wsl'
import { registerSshHandlers } from './ipc/handlers/ssh'
import { registerDesktopChromeHandlers } from './ipc/handlers/desktop-chrome'
import { registerBrowserHandlers } from './ipc/handlers/browser'
import { registerMcpHandlers } from './ipc/handlers/mcp'
import { registerModelRouterHandlers } from './ipc/handlers/model-routers'
import { registerRemoteHandlers } from './ipc/handlers/remote'
import { registerLinkHandlers } from './ipc/handlers/links'
import { registerWorkspaceTaskHandlers } from './ipc/handlers/workspace-tasks'
import { registerTeamBoardHandlers } from './ipc/handlers/team-board'
import { registerImageGenHandlers } from './ipc/handlers/image-gen'
import { registerWebSearchHandlers } from './ipc/handlers/web-search'
import { registerPurgeHandlers } from './ipc/handlers/purge'
import { registerFeedbackHandlers } from './ipc/handlers/feedback'
import { registerKnowledgeBaseHandlers } from './ipc/handlers/knowledge-base'
import { registerDelegateHandlers } from './ipc/handlers/delegate'
import { registerMagpieQuotaHandlers } from './ipc/handlers/magpie-quotas'
import { registerSessionCliHandlers } from './ipc/handlers/session-cli'
import { registerSnapshotHandlers } from './ipc/handlers/snapshot'
import { registerLocalStateHandlers } from './ipc/handlers/local-state'
import { registerDesktopWorktreesHandlers } from './ipc/handlers/desktop-worktrees'
import { registerGitHubHandlers } from './ipc/handlers/github'
import { registerGrowHandlers } from './ipc/handlers/grow'
import { registerGrowPrdProjectHandlers } from './ipc/handlers/grow-prd'
// AI 画布（上游移植）：14 个 ipc:canvas.* 通道
import { registerCanvasHandlers } from './ipc/handlers/canvas'
import { registerPromptPolishHandlers } from './ipc/handlers/prompt-polish'

export { registerHandler, sendEvent } from './ipc/registry'

export function registerAllHandlers(): void {
  registerDialogHandlers()
  registerWorkspaceFsHandlers()
  registerWorkspaceHandlers()
  registerWorkspaceTaskHandlers()
  registerTeamBoardHandlers()
  registerImageGenHandlers()
  registerWebSearchHandlers()
  registerSessionHandlers()
  registerPromptHandlers()
  registerSessionGoalHandlers()
  registerPromptInjectHandlers()
  registerSettingsHandlers()
  registerWindowControlHandlers()
  registerTerminalHandlers()
  registerUsageHandlers()
  registerGitBranchHandlers()
  registerGitBoardHandlers()
  registerBackgroundHandlers()
  registerExtensionUiHandlers()
  registerModelRuntimeHandlers()
  registerModelAuthHandlers()
  registerExtensionHandlers()
  registerAdapterPanelHandlers()
  registerSkillsResourceHandlers()
  registerReviewHandlers()
  registerCommandsSlashHandlers()
  registerPiSdkHandlers()
  registerRuntimeOnboardingHandlers()
  registerMcpHandlers()
  registerModelRouterHandlers()
  registerWslHandlers()
  registerSshHandlers()
  registerDesktopChromeHandlers()
  registerBrowserHandlers()
  registerRemoteHandlers()
  registerLinkHandlers()
  registerPurgeHandlers()
  registerFeedbackHandlers()
  registerKnowledgeBaseHandlers()
  registerDelegateHandlers()
  registerMagpieQuotaHandlers()
  registerSessionCliHandlers()
  registerDesktopWorktreesHandlers()
  registerCanvasHandlers()
  registerGitHubHandlers()
  registerGrowHandlers()
  registerGrowPrdProjectHandlers()
  registerPromptPolishHandlers()
  registerSnapshotHandlers()
  registerLocalStateHandlers()
}
