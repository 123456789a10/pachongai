/**
 * Tavily 搜索后端，注册到 `ctx.web`。
 *
 * 凭据只从环境变量读取；没有凭据时 provider 保持注册但 `available()` 为 false。
 *
 * @module @coridis/web-search-tavily
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { TavilySearchApiProvider } from './provider.js'
import { DEFAULT_BASE_URL } from './transport.js'

export { TavilySearchApiProvider, TAVILY_SEARCH_API_PROVIDER_ID } from './provider.js'

export const name = 'web-search-tavily'

export const inject = ['web']

export interface Config {
  /** 读取 API key 的环境变量名。 */
  apiKeyEnv?: string
  /** API 基础地址。 */
  baseUrl?: string
  /** 未指定时单次请求的条数，1～20。 */
  maxResults?: number
  /** 单次请求超时（ms）。 */
  timeoutMs?: number
  /** 检索深度，影响延迟与计费。 */
  searchDepth?: 'basic' | 'advanced' | 'fast' | 'ultra-fast'
  /** 检索主题：general、news、finance。 */
  topic?: string
}

export const Config: z<Config> = z.object({
  apiKeyEnv: z.string().default('TAVILY_API_KEY'),
  baseUrl: z.string().default(DEFAULT_BASE_URL),
  maxResults: z.number().step(1).min(1).default(10),
  timeoutMs: z.number().step(1).min(1).default(30_000),
  searchDepth: z.union([
    z.const('basic'),
    z.const('advanced'),
    z.const('fast'),
    z.const('ultra-fast'),
  ]).default('basic'),
  topic: z.string(),
})

/** 注册 Tavily provider。 */
export function apply(ctx: Context, config: Config): void {
  const apiKeyEnv = config.apiKeyEnv ?? 'TAVILY_API_KEY'
  const provider = new TavilySearchApiProvider({
    apiKey: process.env[apiKeyEnv]?.trim() || '',
    baseUrl: (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, ''),
    maxResults: config.maxResults ?? 10,
    timeoutMs: config.timeoutMs ?? 30_000,
    searchDepth: config.searchDepth ?? 'basic',
    topic: config.topic,
  })
  ctx.effect(() => ctx.web.registerSearchProvider(provider), 'web-search-tavily:register')
}
