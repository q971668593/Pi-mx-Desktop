/**
 * SSH 主机持久化存储。
 *
 * 上游把 sshHosts 写进 config-store.ts 的 StoreSchema（`sshHosts` 键），
 * 但用户仓库的 config-store 属于并行开发禁区，这里用独立的 electron-store
 * 文件 `pi-desktop-ssh.json` 保存，语义与上游完全一致：
 *   - sshHosts: 用户手工添加/覆盖的主机条目数组
 *   - activeHost: 由当前 agentRuntime 推导（ssh@ 伪发行版 → 主机别名）
 *
 * 本模块被 import 时自动完成 bindSshPersistence 绑定（副作用），
 * ipc/handlers/ssh.ts 引用即可激活，无需改动 config-store.ts。
 */

import Store from 'electron-store'
import { configStore } from '../config-store'
import { bindSshPersistence, type SshHostStoredEntry } from './ssh-config'
import { sshDistroHost } from './ssh-target'

interface SshStoreSchema {
  sshHosts: SshHostStoredEntry[]
}

const store = new Store<SshStoreSchema>({
  name: 'pi-desktop-ssh',
  defaults: {
    sshHosts: [],
  },
})

bindSshPersistence({
  readHosts: () => store.get('sshHosts'),
  writeHosts: (hosts) => store.set('sshHosts', hosts),
  activeHost: () => {
    const runtime = configStore.get('agentRuntime')
    return runtime?.mode === 'wsl' ? sshDistroHost(runtime.distro) : null
  },
})
