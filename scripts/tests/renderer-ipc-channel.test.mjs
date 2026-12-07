import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()

// ipcClient.invoke 会自动补 `ipc:` 前缀，所以源码里的方法名必须是不带前缀的裸名；
// 一旦手写 'ipc:xxx' 就会形成 ipc:ipc:xxx 双重前缀，主进程永远收不到。
// （上游 v0.8.2 在 session-display-meta.ts 里混入了带前缀写法，本测试用于把正确约定锁死。）
describe('renderer ipc invoke channel names', () => {
  it('ipcClient.invoke uses bare method names without ipc: prefix', () => {
    const files = [
      'src/renderer/src/lib/session-display-meta.ts',
      'src/renderer/src/lib/session-worker-sync.ts',
    ]
    for (const rel of files) {
      const src = readFileSync(join(root, rel), 'utf8')
      assert.doesNotMatch(src, /invoke\(\s*['"]ipc:/, `${rel} must not pass ipc:-prefixed names to ipcClient.invoke (it prefixes internally)`)
      assert.match(src, /invoke\(\s*['"]runtime\.getState/, `${rel} should invoke runtime.getState by bare name`)
    }
  })
})
