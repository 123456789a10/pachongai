/**
 * 文件系统 Service Definition：一个执行世界里的路径身份、有界文本读取与原子写入（`ctx.fs`）。
 *
 * 本包只定义契约，不提供实现。`fs-local`（宿主机）与未来的 `fs-sandbox`（受限后端）
 * 都实现同一个 `FileSystem`，模型侧工具与策略插件因此无需感知后端差异。
 *
 * @module @coridis/fs
 */

import { Service, type Context } from '@deepseek-ai/cordis'

declare module '@deepseek-ai/cordis' {
  interface Context {
    fs: FileSystem
  }
}

/** 执行世界中的稳定路径身份。别名路径应解析到同一个 target。 */
export interface FsTarget {
  readonly path: string
}

/** 文本读取窗口。offset 从 1 开始计行。 */
export interface FsReadOptions {
  readonly offset?: number
  readonly limit?: number
}

export interface FsReadResult {
  readonly text: string
  readonly truncated: boolean
}

export interface FsStat {
  readonly type: 'file' | 'directory'
  readonly size: number
}

/** 文件系统提供者契约。实现必须观察 `signal`，并在取消后尽快返回。 */
export abstract class FileSystem extends Service {
  constructor(ctx: Context) {
    super(ctx, 'fs')
  }

  /** 把用户输入解析为目标。越界检查属于实现方的策略。 */
  abstract resolve(path: string): FsTarget

  /** 查询文件或目录；不存在时返回 undefined。 */
  abstract stat(target: FsTarget, signal?: AbortSignal): Promise<FsStat | undefined>

  /** 读取有界 UTF-8 文本。二进制内容必须以结构化错误拒绝。 */
  abstract readText(
    target: FsTarget,
    options?: FsReadOptions,
    signal?: AbortSignal,
  ): Promise<FsReadResult>

  /** 原子写入 UTF-8 文本：实现应避免留下半截文件。 */
  abstract writeText(target: FsTarget, text: string, signal?: AbortSignal): Promise<void>
}
