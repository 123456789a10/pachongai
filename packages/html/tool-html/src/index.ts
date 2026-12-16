/**
 * 面向模型的 `html_extract` 工具（消费 `ctx.html`）。
 *
 * 工具只负责参数校验与输出渲染；解析由 `ctx.html` 的 provider 决定。
 * 传 `item_selector` 时按条目抽字段，不传时退化为整页正文。
 *
 * @module @coridis/tool-html
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@coridis/tools'
import type {} from '@coridis/html'

export const name = 'tool-html'

export const inject = ['tools', 'html']

export interface Config {
  /** 单次最多返回多少行。 */
  maxRows?: number
  /** 单行字段的最大字符数。 */
  maxCellLength?: number
}

export const Config: z<Config> = z.object({
  maxRows: z.number().step(1).min(1).default(200),
  maxCellLength: z.number().step(1).min(1).default(200),
})

interface ExtractArgs {
  html: string
  item_selector?: string
  fields?: Record<string, string>
  limit?: number
  format?: string
}

/** 渲染成「表头 + 制表符分隔行」，比 JSON 省 token。 */
function render(rows: readonly Record<string, string>[], maxCell: number): string {
  if (rows.length === 0) return '(没有匹配到条目)'
  const columns = Object.keys(rows[0] ?? {})
  // 先压平制表符再截断：反过来的话超长单元格里的 tab 会撑出多余的列，整行错位
  const cell = (value: string): string => {
    const flat = value.replace(/\t/g, ' ')
    return flat.length > maxCell ? `${flat.slice(0, maxCell)}…` : flat
  }
  const lines = [columns.join('\t')]
  for (const row of rows) lines.push(columns.map((column) => cell(row[column] ?? '')).join('\t'))
  return lines.join('\n')
}

/** 注册 HTML 工具。 */
export function apply(ctx: Context, config: Config): void {
  const maxRows = config.maxRows ?? 200
  const maxCell = config.maxCellLength ?? 200

  ctx.effect(() =>
    ctx.tools.register(
      defineTool<ExtractArgs, string>({
        name: 'html_extract',
        description:
          '解析一段已经在你手里的 HTML 源码，按条目抽字段或取正文。抓在线网页不要用它：你拿不到页面的原始 HTML，web_fetch 默认只回清洗后的正本，猜着填 html 只会得到「命中 0 项」。在线页面直接用 crawl_pages（多页列表）或 web_fetch（单页正文）。',
        parameters: {
          type: 'object',
          properties: {
            html: { type: 'string', description: '待解析的 HTML 源码；必须是真实内容，不能是占位符' },
            item_selector: {
              type: 'string',
              description: '条目选择器，例如 ul.list > li；省略则返回整页正文',
            },
            fields: {
              type: 'object',
              description:
                '字段名到取值规则的映射。四种写法：`a@href` 取条目内节点的属性，`.title` 取条目内文本，`@href` 取条目自身属性，`@tagName` 取条目标签名',
              additionalProperties: { type: 'string' },
            },
            limit: { type: 'number', description: '最多返回多少行，受工具上限约束' },
            format: {
              type: 'string',
              description: 'tsv（默认，省 token）或 json（可原样传给 export_rows）',
            },
          },
          required: ['html'],
        },
        async execute(args, exec) {
          void exec.signal
          const html = String(args.html ?? '')
          const selector = args.item_selector?.trim()

          if (!selector) {
            const page = await ctx.html.text(html)
            const body = page.title ? `${page.title}\n\n${page.text}` : page.text
            return page.structured
              ? `${body}\n\n[结构化数据 JSON-LD]\n${page.structured}`
              : body
          }

          const limit = Math.min(args.limit ?? maxRows, maxRows)
          const result = await ctx.html.query({
            html,
            itemSelector: selector,
            fields: args.fields,
            limit,
          })
          const body = render(result.rows, maxCell)
          const summary = `命中 ${result.total} 项，返回 ${result.rows.length} 行`

          if ((args.format ?? 'tsv').toLowerCase() === 'json') {
            return JSON.stringify(result.rows)
          }
          return result.truncated ? `${summary}（已截断）\n${body}` : `${summary}\n${body}`
        },
      }),
    ),
  'tool-html:extract')
}
