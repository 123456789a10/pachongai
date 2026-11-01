/**
 * 面向模型的 `read` 工具（消费 `ctx.fs`）。
 *
 * 工具只负责 schema、参数校验、读取窗口与输出渲染；路径身份与 I/O 由 `ctx.fs`
 * 的 provider 决定。后续在同包内扩展 write / edit，在 `tool-fs-search` 中扩展
 * glob / grep。
 *
 * @module @coridis/tool-fs
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@coridis/tools'
import type {} from '@coridis/fs'

export const name = 'tool-fs'

export const inject = ['tools', 'fs']

export interface Config {
  /** 是否注册 `read`。 */
  read?: boolean
  /** 一次读取返回的最大行数。 */
  readLimit?: number
  /** 单行超过该字符数时截断。 */
  readMaxLineLength?: number
}

export const Config: z<Config> = z.object({
  read: z.boolean().default(true),
  readLimit: z.number().step(1).min(1).default(2000),
  readMaxLineLength: z.number().step(1).min(1).default(2000),
})

interface ReadArgs {
  path: string
  offset?: number
  limit?: number
}

/** 注册文件工具。 */
export function apply(ctx: Context, config: Config): void {
  if (config.read === false) return

  const maxLines = config.readLimit ?? 2000
  const maxLineLength = config.readMaxLineLength ?? 2000

  ctx.effect(() =>
    ctx.tools.register(
      defineTool<ReadArgs, string>({
        name: 'read',
        description: '读取 UTF-8 文本文件，按行分页返回。',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '文件路径' },
            offset: { type: 'number', description: '起始行号，从 1 开始' },
            limit: { type: 'number', description: '最多返回多少行' },
          },
          required: ['path'],
        },
        async execute(args, exec) {
          const target = ctx.fs.resolve(String(args.path))
          const result = await ctx.fs.readText(
            target,
            { offset: args.offset, limit: Math.min(args.limit ?? maxLines, maxLines) },
            exec.signal,
          )
          const text = result.text
            .split('\n')
            .map((line) => (line.length > maxLineLength ? `${line.slice(0, maxLineLength)}…` : line))
            .join('\n')
          return result.truncated ? `${text}\n\n[已截断]` : text
        },
      }),
    ),
  'tool-fs:read')
}
