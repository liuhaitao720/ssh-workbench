import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { ProjectRecord } from '../shared/types'

/**
 * 项目记录持久化：baseDir/projects.json。
 * 原子写（.tmp + rename）；load 容错（缺失/损坏 → 空列表）。
 * 构造注入 baseDir，模块不触碰 electron API（可测性）。
 */
export class ProjectStore {
  private readonly file: string

  constructor(baseDir: string) {
    this.file = join(baseDir, 'projects.json')
  }

  list(): ProjectRecord[] {
    return this.load()
  }

  get(id: string): ProjectRecord | undefined {
    return this.load().find((p) => p.id === id)
  }

  /**
   * 按 dir 查重（Windows 大小写不敏感）返回既有记录；否则新建（uuid、name=目录
   * basename、isGit=注册时检测）。connectionId（S5，7.1=A）非空=远程项目归属，
   * 同 dir 不同 connectionId 视为不同记录（本机/远程路径字符串可能同名——开发机
   * 本机与 VM 同路径时不得互相吞并）；缺省调用行为与既有单参形态逐字节一致。
   */
  add(dir: string, isGit: boolean, connectionId?: string): ProjectRecord {
    const all = this.load()
    const wanted = connectionId ?? ''
    const existing = all.find(
      (p) => p.dir.toLowerCase() === dir.toLowerCase() && (p.connectionId ?? '') === wanted
    )
    if (existing) return existing
    const record: ProjectRecord = {
      id: randomUUID(),
      name: basename(dir),
      dir,
      isGit,
      ...(connectionId !== undefined && connectionId !== '' ? { connectionId } : {}),
      createdAt: new Date().toISOString()
    }
    this.save([...all, record])
    return record
  }

  remove(id: string): boolean {
    const all = this.load()
    const next = all.filter((p) => p.id !== id)
    if (next.length === all.length) return false
    this.save(next)
    return true
  }

  /**
   * 更新已有项目的 git 标记（远程项目离线注册时 isGit=false，连接就绪后补跑探测用）。
   * add() 对同 dir+connectionId 的既有记录直接返回、不会修正 isGit，故独立提供更新口。
   */
  setGit(id: string, isGit: boolean): boolean {
    const all = this.load()
    const idx = all.findIndex((p) => p.id === id)
    if (idx < 0) return false
    if (all[idx]!.isGit === isGit) return true
    all[idx] = { ...all[idx]!, isGit }
    this.save(all)
    return true
  }

  /** 仅改 name 字段；不存在返回 undefined（由调用方决定报错语义） */
  rename(id: string, name: string): ProjectRecord | undefined {
    const all = this.load()
    const idx = all.findIndex((p) => p.id === id)
    if (idx < 0) return undefined
    all[idx] = { ...all[idx], name }
    this.save(all)
    return all[idx]
  }

  /**
   * v2.8 模式 L：设置/清除本地镜像目录（mirrorDir=undefined 即清除该键——镜像删除
   * 走手动清目录 + 本口复位）。不存在返回 undefined（由调用方决定报错语义）。
   */
  setMirrorDir(id: string, mirrorDir: string | undefined): ProjectRecord | undefined {
    const all = this.load()
    const idx = all.findIndex((p) => p.id === id)
    if (idx < 0) return undefined
    if (mirrorDir !== undefined) {
      all[idx] = { ...all[idx]!, mirrorDir }
    } else {
      const { mirrorDir: _dropped, ...rest } = all[idx]!
      all[idx] = rest
    }
    this.save(all)
    return all[idx]
  }

  private load(): ProjectRecord[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      return Array.isArray(parsed) ? (parsed as ProjectRecord[]) : []
    } catch {
      return []
    }
  }

  private save(records: ProjectRecord[]): void {
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(records, null, 2), 'utf8')
    renameSync(tmp, this.file)
  }
}
