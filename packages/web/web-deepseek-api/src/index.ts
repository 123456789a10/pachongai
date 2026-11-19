/**
 * DeepSeek Search API 后端，注册到 `ctx.web`。
 *
 * 接口：`POST {base}/v1/tools/search`，请求体 `{ query, count, ori_question?, localization?, need_content }`，
 * 响应 `results[]` 带 title / url / snippet / summary / content / date。
 * 凭据只从环境变量读取；没有凭据时 provider 保持注册但 `available()` 为 false。
 *
 * @module @coridis/web-deepseek-api
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { DeepSeekSearchApiProvider } from './provider.js'
import { DEFAULT_BASE_URL } from './transport.js'

export { DeepSeekSearchApiProvider, DEEPSEEK_SEARCH_API_PROVIDER_ID } from './provider.js'

export const name = 'web-deepseek-api'

export const inject = ['web']

export interface Config {
  /** 读取 API key 的环境变量名。 */
  apiKeyEnv?: string
  /** 读取 base URL 的环境变量名。 */
  baseUrlEnv?: string
  /** 单次请求的结果条数，1～50。 */
  maxResults?: number
  /** 单次请求超时（ms）。 */
  timeoutMs?: number
  /** 是否请求网页正文；正文会显著增大响应。 */
  needContent?: boolean
  /** 本地化偏好的 IP 地址，映射到 Search API 的 `localization`。 */
  localization?: string
}

export const Config: z<Config> = z.object({
  apiKeyEnv: z.string().default('DEEPSEEK_API_KEY'),
  baseUrlEnv: z.string().default('DEEPSEEK_BASE_URL'),
  maxResults: z.number().step(1).min(1).default(10),
  timeoutMs: z.number().step(1).min(1).default(30_000),
  needContent: z.boolean().default(false),
  localization: z.string(),
})

/** 注册 DeepSeek Search API provider。 */
export function apply(ctx: Context, config: Config): void {
  const apiKeyEnv = config.apiKeyEnv ?? 'DEEPSEEK_API_KEY'
  const baseUrlEnv = config.baseUrlEnv ?? 'DEEPSEEK_BASE_URL'
  const provider = new DeepSeekSearchApiProvider({
    apiKey: process.env[apiKeyEnv]?.trim() || undefined,
    baseUrl: (process.env[baseUrlEnv]?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    maxResults: config.maxResults ?? 10,
    timeoutMs: config.timeoutMs ?? 30_000,
    needContent: config.needContent ?? false,
    localization: config.localization,
  })
  ctx.effect(() => ctx.web.registerSearchProvider(provider), 'web-deepseek-api:register')
}
