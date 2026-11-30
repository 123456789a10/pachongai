/**
 * 面向模型的 `web_fetch` 工具（消费 `ctx.web` 与 `ctx.robots`）。
 *
 * 本包只拥有 schema、参数校验、输出裁剪与展示，不 import 任何具体 provider。
 * provider 缺失时工具仍然可见，调用时返回结构化错误，普通失败不结束 turn。
 *
 * 抓取前先过 `ctx.robots`：判定不允许时**不发起请求**，直接返回跳过原因。
 * `web_search` 由 [`@coridis/tool-web-search`](../tool-web-search/) 提供。
 *
 * @module @coridis/tool-web
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@coridis/tools'
import type {} from '@coridis/web'
import type {} from '@coridis/robots'
import type {} from '@coridis/html'

export const name = 'tool-web'

export const inject = ['tools', 'web', 'robots', 'html']

export interface Config {
  /** 是否注册 `web_fetch`。 */
  fetch?: boolean
  /** 单次工具调用超时（ms）。 */
  timeoutMs?: number
  /** `web_fetch` 输出的字符上限。 */
  fetchMaxOutputChars?: number
  /** 是否在抓取前判定 robots.txt。 */
  respectRobots?: boolean
}

export const Config: z<Config> = z.object({
  fetch: z.boolean().default(true),
  timeoutMs: z.number().step(1).min(1).default(30_000),
  fetchMaxOutputChars: z.number().step(1).min(1).default(200_000),
  respectRobots: z.boolean().default(true),
})

/** 只有 HTML 需要转正文；Markdown 与纯文本原样交出。 */
function isHtml(contentType: string | undefined, text: string): boolean {
  return /html/i.test(contentType ?? '') || /^\s*<(!doctype|html)/i.test(text)
}

interface FetchArgs {
  url: string
  provider?: string
}

/** 注册 `web_fetch`。 */
export function apply(ctx: Context, config: Config): void {
  if (config.fetch === false) return

  const timeoutMs = config.timeoutMs ?? 30_000
  const respectRobots = config.respectRobots !== false

  ctx.effect(
    () =>
      ctx.tools.register(
        defineTool<FetchArgs, string>({
          name: 'web_fetch',
          description:
            '抓取一个网页并返回正文。默认由 DeepSeek Fetch API 抓取并返回 Markdown；该后端拒绝或抓不到时，可改用 provider=chrome 让本机 Chrome 渲染，HTML 会自动清洗成正文。命中 robots.txt 禁止时不会发起请求。',
          parameters: {
            type: 'object',
            properties: {
              url: { type: 'string', description: '完整 URL' },
              provider: {
                type: 'string',
                description: '抓取后端：chrome（本机渲染，慢但能拿到 JS 内容）；省略则用默认后端',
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
            // 渲染后端交回的是整页 DOM，直接给模型是几十万字节的标签噪声；
            // 这里统一转成可读正文。需要原样标签时用 html_extract 再取。
            const raw = result.text
            const body = isHtml(result.contentType, raw)
              ? await ctx.html.text(raw).then((page) => (page.title ? `${page.title}\n\n${page.text}` : page.text))
              : raw
            const limit = config.fetchMaxOutputChars ?? 200_000
            const text = body.length > limit ? `${body.slice(0, limit)}\n[已截断]` : body
            return `HTTP ${result.status} ${result.contentType ?? ''}\n\n${text}`
          },
        }),
      ),
    'tool-web:fetch',
  )
}
