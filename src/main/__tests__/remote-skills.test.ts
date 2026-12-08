import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyRemoteSkillFolder, importRemoteSkillFolder } from '../remote-skills'
import type { ConnectionManager, SftpSession } from '../ssh/connection-manager'

function makeMockConn(): {
  conn: ConnectionManager
  commands: string[]
  writes: Array<{ path: string; data: string }>
} {
  const commands: string[] = []
  const writes: Array<{ path: string; data: string }> = []
  const sftp: SftpSession = {
    list: async () => [],
    readFile: async () => Buffer.from(''),
    mkdir: async () => undefined,
    writeFile: async (path, data) => {
      writes.push({ path, data: data.toString('utf8') })
    }
  }
  const conn = {
    async exec(_cid: string, command: string) {
      commands.push(command)
      if (command.includes('printf %s "$HOME"')) {
        return { code: 0, stdout: '/home/vm', stderr: '' }
      }
      return { code: 0, stdout: 'ok', stderr: '' }
    },
    async sftp(_cid: string) {
      return sftp
    }
  } as unknown as ConnectionManager
  return { conn, commands, writes }
}

describe('remote-skills（按 agent 映射远程默认 skills 目录）', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('importRemoteSkillFolder：claude→.claude/skills，codebuddy→.codebuddy/skills，agy→.agents/skills', async () => {
    const src = mkdtempSync(join(tmpdir(), 'cwb-rskill-'))
    dirs.push(src)
    writeFileSync(join(src, 'SKILL.md'), '---\nname: demo\n---\n')
    const base = src.split(/[\\/]/).pop()!

    const mock = makeMockConn()
    expect(await importRemoteSkillFolder(mock.conn, 'c1', src, 'claude')).toBe(`/home/vm/.claude/skills/${base}`)
    expect(await importRemoteSkillFolder(mock.conn, 'c1', src, 'codebuddy')).toBe(`/home/vm/.codebuddy/skills/${base}`)
    expect(await importRemoteSkillFolder(mock.conn, 'c1', src, 'agy')).toBe(`/home/vm/.agents/skills/${base}`)
    expect(mock.writes.map((w) => w.path)).toEqual([
      `/home/vm/.claude/skills/${base}/SKILL.md`,
      `/home/vm/.codebuddy/skills/${base}/SKILL.md`,
      `/home/vm/.agents/skills/${base}/SKILL.md`
    ])
  })

  it('copyRemoteSkillFolder：VM 内复制到 agy 默认 ~/.agents/skills', async () => {
    const mock = makeMockConn()
    const dest = await copyRemoteSkillFolder(mock.conn, 'c1', '/home/vm/.claude/skills/pdf', 'agy')
    expect(dest).toBe('/home/vm/.agents/skills/pdf')
    expect(mock.commands[1]).toContain("'/home/vm/.agents/skills/pdf'")
  })
})
