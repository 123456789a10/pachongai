/**
 * DeepSeek Fetch API 后端，注册到 `ctx.web`。
 *
 * 接口：`POST {base}/v1/tools/fetch`，请求体 `{ url }`，响应 `{ content }`（页面 Markdown）。
 * 凭据只从环境变量读取；没有凭据时 provider 保持注册但 `available()` 为 false。
 *
 * @module @coridis/web-fetch-deepseek
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { DeepSeekFetchApiProvider } from './provider.js'
import { DEFAULT_BASE_URL } from './transport.js'

export { DeepSeekFetchApiProvider, DEEPSEEK_FETCH_API_PROVIDER_ID } from './provider.js'

export const name = 'web-fetch-deepseek'

export const inject = ['web']

export interface Config {
  /** 读取 API key 的环境变量名。 */
  apiKeyEnv?: string
  /** 读取 base URL 的环境变量名。 */
  baseUrlEnv?: string
  /** 单次请求超时（ms）。 */
  timeoutMs?: number
}

export const Config: z<Config> = z.object({
  apiKeyEnv: z.string().default('DEEPSEEK_API_KEY'),
  baseUrlEnv: z.string().default('DEEPSEEK_BASE_URL'),
  timeoutMs: z.number().step(1).min(1).default(30_000),
})

/** 注册 DeepSeek Fetch API provider。 */
export function apply(ctx: Context, config: Config): void {
  const apiKeyEnv = config.apiKeyEnv ?? 'DEEPSEEK_API_KEY'
  const baseUrlEnv = config.baseUrlEnv ?? 'DEEPSEEK_BASE_URL'
  const provider = new DeepSeekFetchApiProvider({
    apiKey: process.env[apiKeyEnv]?.trim() || '',
    baseUrl: (process.env[baseUrlEnv]?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    timeoutMs: config.timeoutMs ?? 30_000,
  })
  ctx.effect(() => ctx.web.registerFetchProvider(provider), 'web-fetch-deepseek:register')
}
