/**
 * Firecrawl 抓取后端，注册到 `ctx.web`。
 *
 * 接口：`POST {base}/v2/scrape`，请求体 `{ url, formats, onlyMainContent }`，
 * 响应 `{ success, data: { markdown | html } }`。凭据只从环境变量读取；
 * 没有凭据时 provider 保持注册但 `available()` 为 false，不参与后端选择。
 *
 * @module @coridis/web-fetch-firecrawl
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { FirecrawlFetchProvider } from './provider.js'
import { DEFAULT_BASE_URL } from './transport.js'

export { FirecrawlFetchProvider, FIRECRAWL_FETCH_PROVIDER_ID } from './provider.js'

export const name = 'web-fetch-firecrawl'

export const inject = ['web']

export interface Config {
  /** 读取 API key 的环境变量名。 */
  apiKeyEnv?: string
  /** 读取 base URL 的环境变量名；自建实例指向自己的地址。 */
  baseUrlEnv?: string
  /** 单次请求超时（ms）；Firecrawl 排队渲染，比静态抓取慢。 */
  timeoutMs?: number
  /**
   * 本进程最多发起多少次计费抓取；0 表示不限。
   *
   * 额度按账号计，一次失控的翻页或选择器试错就能耗掉整月配额。达到上限后
   * `available()` 转为 false，工具会改用其他后端，而不是继续扣费。
   */
  maxCalls?: number
}

export const Config: z<Config> = z.object({
  apiKeyEnv: z.string().default('FIRECRAWL_API_KEY'),
  baseUrlEnv: z.string().default('FIRECRAWL_BASE_URL'),
  timeoutMs: z.number().step(1).min(1).default(60_000),
  maxCalls: z.number().step(1).min(0).default(0),
})

/** 注册 Firecrawl provider。 */
export function apply(ctx: Context, config: Config): void {
  const apiKeyEnv = config.apiKeyEnv ?? 'FIRECRAWL_API_KEY'
  const baseUrlEnv = config.baseUrlEnv ?? 'FIRECRAWL_BASE_URL'
  const provider = new FirecrawlFetchProvider({
    apiKey: process.env[apiKeyEnv]?.trim() || '',
    baseUrl: (process.env[baseUrlEnv]?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    timeoutMs: config.timeoutMs ?? 60_000,
    maxCalls: config.maxCalls ?? 0,
  })
  ctx.effect(() => ctx.web.registerFetchProvider(provider), 'web-fetch-firecrawl:register')
}
