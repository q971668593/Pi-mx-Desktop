/**
 * T10 验收核心：「拒绝校验和不符的更新包」。
 * 覆盖清单解析、条目查找、四种拒绝路径（格式损坏/无条目/文件缺失/摘要不符）与验证通过。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  findChecksumAssetUrl,
  findChecksumEntry,
  parseChecksumManifest,
  verifyArtifactAgainstManifest,
} from '../update-verify'

let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pi-desktop-update-verify-'))
})

afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* Windows 句柄延迟释放 */
  }
})

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

describe('parseChecksumManifest', () => {
  it('解析标准 sha256sum 双空格格式', () => {
    const entries = parseChecksumManifest(`${sha256('a')}  Pi-1.0.0-x64.exe\n${sha256('b')}  Pi-1.0.0.AppImage\n`)
    expect(entries).toHaveLength(2)
    expect(entries[0]).toEqual({ sha256: sha256('a'), path: 'Pi-1.0.0-x64.exe' })
  })

  it('空行被跳过', () => {
    expect(parseChecksumManifest(`\n${sha256('a')}  x.exe\n\n`)).toHaveLength(1)
  })

  it('格式损坏的行抛错（拒绝模糊解析）', () => {
    expect(() => parseChecksumManifest('not-a-hash  x.exe')).toThrow(/格式损坏/)
    expect(() => parseChecksumManifest(`${sha256('a').slice(0, 32)}  x.exe`)).toThrow()
  })
})

describe('findChecksumEntry', () => {
  const entries = parseChecksumManifest(`${sha256('a')}  sub/dir/Pi-1.0.0.exe\n`)
  it('精确命中', () => {
    expect(findChecksumEntry(entries, 'sub/dir/Pi-1.0.0.exe')?.sha256).toBe(sha256('a'))
  })
  it('./ 前缀等价', () => {
    expect(findChecksumEntry(entries, './sub/dir/Pi-1.0.0.exe')).not.toBeNull()
  })
  it('不存在的路径返回 null', () => {
    expect(findChecksumEntry(entries, 'evil.exe')).toBeNull()
  })
})

describe('verifyArtifactAgainstManifest（T10 拒绝契约）', () => {
  it('摘要一致 = verified', async () => {
    writeFileSync(join(dir, 'app.exe'), 'installer-bytes')
    const manifest = `${sha256('installer-bytes')}  app.exe\n`
    const result = await verifyArtifactAgainstManifest(manifest, 'app.exe', join(dir, 'app.exe'))
    expect(result.status).toBe('verified')
  })

  it('摘要不符 = rejected 且说明原因', async () => {
    writeFileSync(join(dir, 'app.exe'), 'tampered-bytes')
    const manifest = `${sha256('installer-bytes')}  app.exe\n`
    const result = await verifyArtifactAgainstManifest(manifest, 'app.exe', join(dir, 'app.exe'))
    expect(result.status).toBe('rejected')
    if (result.status === 'rejected') expect(result.reason).toMatch(/校验和不符/)
  })

  it('manifest 无条目 = rejected（防替换下载包）', async () => {
    writeFileSync(join(dir, 'evil.exe'), 'evil')
    const manifest = `${sha256('installer-bytes')}  app.exe\n`
    const result = await verifyArtifactAgainstManifest(manifest, 'evil.exe', join(dir, 'evil.exe'))
    expect(result.status).toBe('rejected')
    if (result.status === 'rejected') expect(result.reason).toMatch(/没有/)
  })

  it('文件读不到 = rejected', async () => {
    const manifest = `${sha256('x')}  missing.exe\n`
    const result = await verifyArtifactAgainstManifest(manifest, 'missing.exe', join(dir, 'missing.exe'))
    expect(result.status).toBe('rejected')
  })

  it('manifest 格式损坏 = rejected', async () => {
    writeFileSync(join(dir, 'app.exe'), 'x')
    const result = await verifyArtifactAgainstManifest('garbage line', 'app.exe', join(dir, 'app.exe'))
    expect(result.status).toBe('rejected')
  })
})

describe('findChecksumAssetUrl', () => {
  it('从 assets 里找 SHA256SUMS.txt', () => {
    expect(
      findChecksumAssetUrl([
        { name: 'Pi-1.0.0.exe', url: 'https://x/exe' },
        { name: 'SHA256SUMS.txt', url: 'https://x/sums' },
      ]),
    ).toBe('https://x/sums')
  })
  it('无清单资产返回 null', () => {
    expect(findChecksumAssetUrl([{ name: 'Pi-1.0.0.exe', url: 'https://x/exe' }])).toBeNull()
  })
})

describe('GitHub 资产名空格→点号规约', () => {
  it('清单写带空格的本地产物名时，仍能匹配 GitHub 资产名（点号）', async () => {
    // SHA256SUMS 由 CI 在本地构建目录生成，文件名带空格；GitHub 上传后资产名空格变点号
    const manifest = `${'a'.repeat(64)}  Pi mx-Setup-2.2.4-x64.exe\n`
    const entry = findChecksumEntry(parseChecksumManifest(manifest), 'Pi.mx-Setup-2.2.4-x64.exe')
    expect(entry).not.toBeNull()
    expect(entry?.path).toBe('Pi mx-Setup-2.2.4-x64.exe')
  })

  it('清单写点号资产名时，反向也能匹配', async () => {
    const manifest = `${'b'.repeat(64)}  Pi.mx-Setup-2.2.4-x64.exe\n`
    const entry = findChecksumEntry(parseChecksumManifest(manifest), 'Pi mx-Setup-2.2.4-x64.exe')
    expect(entry).not.toBeNull()
  })
})
