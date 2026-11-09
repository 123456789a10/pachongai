/**
 * 宿主机文件系统后端：提供 `ctx.fs` 的本地实现。
 *
 * `cwd` 是相对路径的解析基准，不是安全边界；需要写入隔离时挂载受限后端，
 * 或用工具执行策略插件拦截。
 *
 * @module @coridis/fs-local
 */

import { type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { FileSystem, type FsReadOptions, type FsReadResult, type FsStat, type FsTarget } from '@coridis/fs'

export interface Config {
  /** 相对路径的解析基准，默认 `process.cwd()`。 */
  cwd?: string
  /** 单次读取的 UTF-8 字节上限。 */
  maxReadBytes?: number
}

export const Config: z<Config> = z.object({
  cwd: z.string().default(process.cwd()),
  maxReadBytes: z.number().step(1).min(1).default(1_000_000),
})

/** 本地文件系统提供者。 */
export class LocalFileSystem extends FileSystem {
  static Config = Config

  private readonly cwd: string
  private readonly maxReadBytes: number

  constructor(ctx: Context, config: Config) {
    super(ctx)
    this.cwd = resolve(config.cwd ?? process.cwd())
    this.maxReadBytes = config.maxReadBytes ?? 1_000_000
  }

  override resolve(path: string): FsTarget {
    return { path: isAbsolute(path) ? resolve(path) : resolve(this.cwd, path) }
  }

  override async stat(target: FsTarget, signal?: AbortSignal): Promise<FsStat | undefined> {
    signal?.throwIfAborted()
    try {
      const info = await stat(target.path)
      if (info.isDirectory()) return { type: 'directory', size: 0 }
      if (info.isFile()) return { type: 'file', size: info.size }
      return undefined
    } catch {
      return undefined
    }
  }

  override async readText(
    target: FsTarget,
    options?: FsReadOptions,
    signal?: AbortSignal,
  ): Promise<FsReadResult> {
    signal?.throwIfAborted()
    const info = await this.stat(target, signal)
    if (!info) throw new Error(`找不到文件：${target.path}`)
    if (info.type === 'directory') throw new Error(`不是文件：${target.path}`)
    if (info.size > this.maxReadBytes) {
      throw new Error(`文件过大（${info.size} 字节，上限 ${this.maxReadBytes}）：${target.path}`)
    }

    const raw = await readFile(target.path, { signal })
    if (raw.includes(0)) throw new Error(`疑似二进制文件：${target.path}`)

    const lines = raw.toString('utf8').split('\n')
    const offset = Math.max(1, options?.offset ?? 1)
    const limit = Math.max(1, options?.limit ?? lines.length)
    const slice = lines.slice(offset - 1, offset - 1 + limit)
    return { text: slice.join('\n'), truncated: offset - 1 + slice.length < lines.length }
  }

  override async writeText(target: FsTarget, text: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    await mkdir(dirname(target.path), { recursive: true })
    const temporary = `${target.path}.tmp-${process.pid}`
    await writeFile(temporary, text, { encoding: 'utf8', signal })
    await rename(temporary, target.path)
  }
}


export default LocalFileSystem
