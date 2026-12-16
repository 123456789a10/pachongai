/**
 * 本机 Firecrawl runner 插件：在宿主进程内监听兼容 `/v2/scrape` 的 HTTP 地址。
 *
 * 不注册抓取 provider：`web-fetch-firecrawl` 把 `FIRECRAWL_BASE_URL` 指向这里即可。
 *
 * @module @coridis/firecrawl-runner
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { startRunnerServer } from './server.js'

export { toMarkdown, type MarkdownOptions } from './markdown.js'
export {
  startRunnerServer,
  type Renderer,
  type RunnerServerHandle,
  type RunnerServerOptions,
} from './server.js'

export const name = 'firecrawl-runner'

export interface Config {
  /** 监听地址；默认只监听回环。 */
  host?: string
  /** 监听端口；默认 8787。 */
  port?: number
  /** Chrome 可执行文件路径。 */
  binaryPath?: string
  /** 虚拟时间预算（ms）。 */
  virtualTimeBudgetMs?: number
  /** Chrome 页面加载超时（ms）。 */
  pageTimeoutMs?: number
  /** 进程级超时（ms）。 */
  timeoutMs?: number
  /** 导出的 DOM 字节上限。 */
  maxHtmlBytes?: number
  /** 渲染请求使用的 UA。 */
  userAgent?: string
  /** 渲染请求声明的语言。 */
  acceptLanguage?: string
}

export const Config: z<Config> = z.object({
  host: z.string().default('127.0.0.1'),
  port: z.number().step(1).min(0).default(8787),
  binaryPath: z.string().default('google-chrome'),
  virtualTimeBudgetMs: z.number().step(1).min(500).default(12_000),
  pageTimeoutMs: z.number().step(1).min(500).default(15_000),
  timeoutMs: z.number().step(1).min(1_000).default(40_000),
  maxHtmlBytes: z.number().step(1).min(1).default(8_000_000),
  userAgent: z.string().default('coridis-bot/0.1'),
  acceptLanguage: z.string().default('zh-CN,zh;q=0.9'),
})

export async function apply(ctx: Context, config: Config): Promise<() => void> {
  const { host, port, ...chrome } = config
  const handle = await startRunnerServer({ host, port, chrome })
  return ctx.effect(() => () => handle.close(), 'firecrawl-runner:server')
}
