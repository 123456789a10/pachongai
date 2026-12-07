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
  /** 正文短于该字数视为「没抓到内容」，自动换渲染后端重试。0 表示关闭。 */
  thinTextChars?: number
}

export const Config: z<Config> = z.object({
  fetch: z.boolean().default(true),
  timeoutMs: z.number().step(1).min(1).default(30_000),
  fetchMaxOutputChars: z.number().step(1).min(1).default(200_000),
  respectRobots: z.boolean().default(true),
  thinTextChars: z.number().step(1).min(0).default(400),
})

/** 只有 HTML 需要转正文；Markdown 与纯文本原样交出。 */
function isHtml(contentType: string | undefined, text: string): boolean {
  return /html/i.test(contentType ?? '') || /^\s*<(!doctype|html)/i.test(text)
}

/** 计数正文里真正有内容的字符，用于判断静态抓取是否只拿到页脚骨架。 */
export function contentChars(text: string): number {
  return text.replace(/\s+/gu, '').length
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
  const thinTextChars = config.thinTextChars ?? 400
  const limit = config.fetchMaxOutputChars ?? 200_000

  /** 把任意抓取结果转成可读正文：HTML 走解析，Markdown 原样。 */
  const toText = async (result: { contentType?: string; text: string }): Promise<string> => {
    if (!isHtml(result.contentType, result.text)) return result.text
    const page = await ctx.html.text(result.text)
    return page.title ? `${page.title}\n\n${page.text}` : page.text
  }

  /**
   * 默认后端常常只拿到服务端渲染的骨架：栏目列表全靠 JS 填充时，
   * 静态 HTML 里只剩页脚版权信息，但照样返回 200。这时换渲染后端重抓，
   * 比让模型自己发现「内容为空、再指定 provider=chrome」少一轮往返。
   */
  const fetchPage = async (
    url: string,
    requested: string | undefined,
    signal: AbortSignal,
  ): Promise<{ result: Awaited<ReturnType<typeof ctx.web.fetch>>; text: string; upgrade?: string }> => {
    // 显式指定后端的调用尊重调用方，不做升级
    if (requested) {
      const result = await ctx.web.fetch({ url, provider: requested }, signal)
      return { result, text: await toText(result) }
    }

    const result = await ctx.web.fetch({ url }, signal)
    const text = await toText(result)
    if (thinTextChars <= 0 || contentChars(text) >= thinTextChars) return { result, text }

    const renderer = ctx.web.fetchProviders().find((item) => item.id === 'chrome' && item.available())
    if (!renderer) return { result, text }

    try {
      const rendered = await ctx.web.fetch({ url, provider: renderer.id }, signal)
      const renderedText = await toText(rendered)
      // 渲染也拿不到更完整的内容时保留原始结果，不假装升级成功
      if (contentChars(renderedText) <= contentChars(text)) return { result, text }
      return { result: rendered, text: renderedText, upgrade: renderer.id }
    } catch (error) {
      // 取消要如实抛出；其余失败退回静态结果，至少不是空手而归
      if (signal.aborted) throw error
      return { result, text }
    }
  }

  ctx.effect(
    () =>
      ctx.tools.register(
        defineTool<FetchArgs, string>({
          name: 'web_fetch',
          description:
            '读取一个网页的正文。搜索结果里的摘要只是索引，需要引用具体数据、解释原因、核实矛盾说法时，先用本工具读正文再作答。默认由 DeepSeek Fetch API 抓取并返回 Markdown；静态抓取只拿到页面骨架时会自动改用本机 Chrome 渲染重抓。HTML 会先清洗成标题与正文。命中 robots.txt 禁止时不会发起请求。',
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
                // 拒绝时把出路说清楚：同一站点上往往还有 robots 允许的分类页与详情页，
                // 模型看到「只会被拒」容易反复重试同一个地址
                return (
                  `已跳过：robots.txt 不允许抓取该地址（${verdict.reason}${detail}）${source}\n${url}\n` +
                  '该路径是站点明确声明的不可抓取范围，本工具不会绕过。' +
                  '若目标是下载入口，可改抓同一站点的分类页、详情页或站点地图中列出的公开地址。'
                )
              }
            }

            const { result, text: body, upgrade } = await fetchPage(url, args.provider, signal)
            const text = body.length > limit ? `${body.slice(0, limit)}\n[已截断]` : body
            const note = upgrade ? `静态抓取内容过少，已改用 ${upgrade} 重抓\n` : ''
            return `${note}HTTP ${result.status} ${result.contentType ?? ''}\n\n${text}`
          },
        }),
      ),
    'tool-web:fetch',
  )
}
