/**
 * 面向模型的 `export_rows` 工具（消费 `ctx.fs`）。
 *
 * 只负责序列化与落盘调用，不做去重与字段校验。CSV 以 UTF-8 BOM 开头，
 * Excel 直接双击打开不会乱码。
 *
 * @module @coridis/tool-export
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@coridis/tools'
import type {} from '@coridis/fs'

export const name = 'tool-export'

export const inject = ['tools', 'fs']

export interface Config {
  /** 单次导出的行数上限。 */
  maxRows?: number
}

export const Config: z<Config> = z.object({
  maxRows: z.number().step(1).min(1).default(10_000),
})

interface Args {
  rows: Record<string, unknown>[]
  path: string
  format?: string
  columns?: string[]
}

/** 需要加引号的单元格：含逗号、引号、换行。 */
function escapeCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function toCsv(rows: readonly Record<string, unknown>[], columns: readonly string[]): string {
  const lines = [columns.map(escapeCell).join(',')]
  for (const row of rows) lines.push(columns.map((column) => escapeCell(row[column])).join(','))
  return `${lines.join('\n')}\n`
}

/** 注册导出工具。 */
export function apply(ctx: Context, config: Config): void {
  const maxRows = config.maxRows ?? 10_000

  ctx.effect(() =>
    ctx.tools.register(
      defineTool<Args, string>({
        name: 'export_rows',
        description: '把结构化行数据导出为 CSV 或 JSON 文件；CSV 带 UTF-8 BOM，Excel 可直接打开。',
        parameters: {
          type: 'object',
          properties: {
            rows: {
              type: 'array',
              description: '行数组，每行是「字段名 → 值」的对象',
              items: { type: 'object' },
            },
            path: { type: 'string', description: '输出文件路径，相对路径以 cwd 为基准' },
            format: { type: 'string', description: 'csv（默认）或 json' },
            columns: {
              type: 'array',
              description: '列顺序；省略时取第一行的键',
              items: { type: 'string' },
            },
          },
          required: ['rows', 'path'],
        },
        async execute(args, exec) {
          const rows = Array.isArray(args.rows) ? args.rows : []
          if (rows.length === 0) return '(没有可导出的行)'
          if (rows.length > maxRows) return `行数 ${rows.length} 超过上限 ${maxRows}，未写入`

          const format = (args.format ?? 'csv').toLowerCase()
          if (format !== 'csv' && format !== 'json') return `不支持的格式：${format}`

          const columns = args.columns?.length ? args.columns : Object.keys(rows[0] ?? {})
          const payload =
            format === 'json'
              ? `${JSON.stringify(rows, null, 2)}\n`
              : `\ufeff${toCsv(rows, columns)}`

          const target = ctx.fs.resolve(String(args.path))
          await ctx.fs.writeText(target, payload, exec.signal)
          const bytes = Buffer.byteLength(payload, 'utf8')
          return `已写入 ${rows.length} 行 × ${columns.length} 列到 ${target.path}（${bytes} 字节，${format}）`
        },
      }),
    ),
  'tool-export:rows')
}
