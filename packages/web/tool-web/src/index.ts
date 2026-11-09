/**
 * 面向模型的 `web_search` 与 `web_fetch` 工具（消费 `ctx.web` 与 `ctx.robots`）。
 *
 * 本包只拥有 schema、参数校验、输出裁剪与展示，不 import 任何具体 provider。
 * provider 缺失时工具仍然可见，调用时返回结构化错误，普通失败不结束 turn。
 *
 * 抓取前先过 `ctx.robots`：判定不允许时**不发起请求**，直接返回跳过原因。
 *
 * @module @coridis/tool-web
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@coridis/tools'
import type {} from '@coridis/web'
import type {} from '@coridis/robots'

export const name = 'tool-web'

export const inject = ['tools', 'web', 'robots']

export interface Config {
  /** 是否注册 `web_search`。 */
  search?: boolean
  /** 是否注册 `web_fetch`。 */
  fetch?: boolean
  /** 单次搜索的结果上限。 */
  searchMaxResults?: number
  /** 单次工具调用超时（ms）。 */
  timeoutMs?: number
  /** `web_fetch` 输出的字符上限。 */
  fetchMaxOutputChars?: number
  /** 是否在抓取前判定 robots.txt。 */
  respectRobots?: boolean
}

export const Config: z<Config> = z.object({
  search: z.boolean().default(true),
  fetch: z.boolean().default(true),
  searchMaxResults: z.number().step(1).min(1).default(8),
  timeoutMs: z.number().step(1).min(1).default(30_000),
  fetchMaxOutputChars: z.number().step(1).min(1).default(200_000),
  respectRobots: z.boolean().default(true),
})

interface SearchArgs {
  query: string
  maxResults?: number
}

interface FetchArgs {
  url: string
  provider?: string
}

/** 注册 web 工具。 */
export function apply(ctx: Context, config: Config): void {
  const timeoutMs = config.timeoutMs ?? 30_000
  const respectRobots = config.respectRobots !== false

  if (config.search !== false) {
    ctx.effect(() =>
      ctx.tools.register(
        defineTool<SearchArgs, string>({
          name: 'web_search',
          description: '检索网页，返回标题、链接与摘要。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '检索词' },
              maxResults: { type: 'number', description: '结果条数上限' },
            },
            required: ['query'],
          },
          async execute(args, exec) {
            const result = await ctx.web.search(
              { query: String(args.query), maxResults: args.maxResults ?? config.searchMaxResults },
              AbortSignal.any([exec.signal, AbortSignal.timeout(timeoutMs)]),
            )
            if (result.sources.length === 0) return '(没有结果)'
            return result.sources
              .map((source, index) =>
                `${index + 1}. ${source.title}\n   ${source.url}${source.summary ? `\n   ${source.summary}` : ''}`)
              .join('\n')
          },
        }),
      ),
      'tool-web:search')
  }

  if (config.fetch !== false) {
    ctx.effect(() =>
      ctx.tools.register(
        defineTool<FetchArgs, string>({
          name: 'web_fetch',
          description:
            '抓取一个网页并返回正文。默认用静态抓取；指定 provider=chrome 可渲染 JavaScript 页面。命中 robots.txt 禁止时不会发起请求。',
          parameters: {
            type: 'object',
            properties: {
              url: { type: 'string', description: '完整 URL' },
              provider: {
                type: 'string',
                description: '抓取后端：http（静态，快）或 chrome（渲染，慢但能拿到 JS 内容）',
              },
            },
            required: ['url'],
          },
          async execute(args, exec) {
            const url = String(args.url)
            const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(timeoutMs)])

            if (respectRobots) {
              const verdict = await ctx.robots.check(url, signal)
              if (!verdict.allowed) {
                const detail = verdict.pattern ? `，命中规则 ${verdict.pattern}` : ''
                const source = verdict.robotsUrl ? `（来源 ${verdict.robotsUrl}）` : ''
                return `已跳过：robots.txt 不允许抓取该地址（${verdict.reason}${detail}）${source}\n${url}`
              }
            }

            const result = await ctx.web.fetch({ url, provider: args.provider }, signal)
            const limit = config.fetchMaxOutputChars ?? 200_000
            const text = result.text.length > limit ? `${result.text.slice(0, limit)}\n[已截断]` : result.text
            return `HTTP ${result.status} ${result.contentType ?? ''}\n\n${text}`
          },
        }),
      ),
      'tool-web:fetch')
  }
}
