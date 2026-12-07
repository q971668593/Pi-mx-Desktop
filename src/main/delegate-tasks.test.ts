import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  archiveDelegateTask,
  archiveDelegateTasks,
  delegateTasksDir,
  listDelegateTasks,
  readDelegateTask,
  saveDelegateTaskTemplate,
} from './delegate-tasks'

const roots: string[] = []

function tempUserData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pi-delegate-tasks-'))
  roots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const TASK = '把 src/main/purge/controller.ts 里的人设解析顺序补进单测，覆盖 source / personaId / default 三条分支。'

describe('委派任务正文落盘', () => {
  it('按内容哈希落盘，索引记元信息与标题', () => {
    const userDataDir = tempUserData()
    const archived = archiveDelegateTask({ runId: 'del_1', agent: 'worker', task: TASK }, { userDataDir })!

    expect(archived.sha8).toMatch(/^[0-9a-f]{8}$/)
    expect(archived.file).toBe(join(delegateTasksDir(userDataDir), archived.sha8, 'task.md'))
    expect(readFileSync(archived.file, 'utf8')).toBe(`${TASK}\n`)
    expect(archived.replayed).toBe(false)
    expect(archived.title.startsWith('把 src/main/purge/controller.ts')).toBe(true)

    const tasks = listDelegateTasks({ userDataDir })
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({ sha8: archived.sha8, agent: 'worker', chars: TASK.length, runIds: ['del_1'] })
  })

  it('同一份正文被另一个 runId 再派发：不新建目录，runIds 追加，replayed=true', () => {
    const userDataDir = tempUserData()
    const first = archiveDelegateTask({ runId: 'del_1', agent: 'worker', task: TASK }, { userDataDir })!
    const second = archiveDelegateTask({ runId: 'del_2', agent: 'worker', task: `  ${TASK}\n` }, { userDataDir })!

    expect(second.sha8).toBe(first.sha8)
    expect(second.replayed).toBe(true)
    const tasks = listDelegateTasks({ userDataDir })
    expect(tasks).toHaveLength(1)
    expect(tasks[0]?.runIds).toEqual(['del_1', 'del_2'])
  })

  it('同一个 runId 重复归档不算复用', () => {
    const userDataDir = tempUserData()
    archiveDelegateTask({ runId: 'del_1', agent: 'worker', task: TASK }, { userDataDir })
    const again = archiveDelegateTask({ runId: 'del_1', agent: 'worker', task: TASK }, { userDataDir })!
    expect(again.replayed).toBe(false)
    expect(listDelegateTasks({ userDataDir })[0]?.runIds).toEqual(['del_1'])
  })

  it('空正文不归档（不建目录、不进索引）', () => {
    const userDataDir = tempUserData()
    expect(archiveDelegateTask({ runId: 'del_1', task: '   \n ' }, { userDataDir })).toBeNull()
    expect(listDelegateTasks({ userDataDir })).toEqual([])
    expect(existsSync(join(delegateTasksDir(userDataDir), 'index.json'))).toBe(false)
  })

  it('批量归档里单条空正文不影响其它条', () => {
    const userDataDir = tempUserData()
    const out = archiveDelegateTasks(
      [
        { runId: 'del_1', agent: 'worker', task: TASK },
        { runId: 'del_2', agent: 'reviewer', task: '' },
        { runId: 'del_3', agent: 'researcher', task: '看一眼 src/main/delegate-tasks.ts 的淘汰逻辑' },
      ],
      { userDataDir },
    )
    expect(Object.keys(out).sort()).toEqual(['del_1', 'del_3'])
  })

  it('读正文：合法 id 返回全文，非法 id 返回 null（挡住路径穿越）', () => {
    const userDataDir = tempUserData()
    const archived = archiveDelegateTask({ runId: 'del_1', task: TASK }, { userDataDir })!
    expect(readDelegateTask(archived.sha8, { userDataDir })).toBe(`${TASK}\n`)
    expect(readDelegateTask('../../etc/passwd', { userDataDir })).toBeNull()
    expect(readDelegateTask('ZZZZZZZZ', { userDataDir })).toBeNull()
  })

  it('目录被手工删掉后，列表里不再出现该条', () => {
    const userDataDir = tempUserData()
    const archived = archiveDelegateTask({ runId: 'del_1', task: TASK }, { userDataDir })!
    rmSync(join(delegateTasksDir(userDataDir), archived.sha8), { recursive: true, force: true })
    expect(listDelegateTasks({ userDataDir })).toEqual([])
  })

  it('手工存模板：空正文报错，有正文按同样规则落盘', () => {
    const userDataDir = tempUserData()
    expect(() => saveDelegateTaskTemplate('  ', { userDataDir })).toThrow('任务正文不能为空')
    const saved = saveDelegateTaskTemplate('固定写法：先读文件再改，不许顺手重构。', { userDataDir, agent: 'worker' })
    expect(readFileSync(saved.file, 'utf8')).toContain('固定写法')
    expect(listDelegateTasks({ userDataDir })).toHaveLength(1)
  })

  it('索引文件损坏时当作空，不抛错', () => {
    const userDataDir = tempUserData()
    mkdirSync(delegateTasksDir(userDataDir), { recursive: true })
    writeFileSync(join(delegateTasksDir(userDataDir), 'index.json'), '{ not json', 'utf8')
    expect(listDelegateTasks({ userDataDir })).toEqual([])
    const archived = archiveDelegateTask({ runId: 'del_9', task: TASK }, { userDataDir })!
    expect(archived.sha8).toMatch(/^[0-9a-f]{8}$/)
  })
})
