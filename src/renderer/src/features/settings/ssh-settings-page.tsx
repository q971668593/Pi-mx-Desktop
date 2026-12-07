import { SshSettingsSection } from '@renderer/features/ssh/ssh-panel'
import { useSettingsDraft } from './settings-draft-context'

/** 设置 → 运行时 → SSH 远程：SSH 主机的唯一管理入口（移植自上游 v0.8.2）。 */
export function SshSettingsPage() {
  const { setAgentRuntime } = useSettingsDraft()
  return <SshSettingsSection onRuntimeSynced={setAgentRuntime} />
}
