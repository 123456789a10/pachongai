/**
 * HTTP 直连抓取后端，注册到 `ctx.web`。
 *
 * 自己发请求、自己按响应头与 `<meta>` 声明的字符集解码，不经过任何远端服务：
 * 零成本、无配额，实测中文政府站 73～733 ms。代价是拿不到依赖 JS 渲染的内容，
 * 这类页面交给 `firecrawl` 或 `chrome`。
 *
 * @module @coridis/web-fetch-http
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { parseSiteCookies } from '@coridis/web'
import { HttpFetchProvider } from './provider.js'

export { HttpFetchProvider, HTTP_FETCH_PROVIDER_ID } from './provider.js'
export { decode, isTextual, imageMediaType } from './transport.js'

export const name = 'web-fetch-http'

export const inject = ['web']

export interface Config {
  /** 单次请求超时（ms）。 */
  timeoutMs?: number
  /** 响应体上限（MB）。 */
  maxBytesMb?: number
  /** 发送的 User-Agent；部分站点按 UA 分流移动版或拒绝默认 UA。 */
  userAgent?: string
  /** 发送的 Accept-Language；中文站点会据此返回中文页面而不是 404。 */
  acceptLanguage?: string
  /** 读取站点会话 Cookie 的环境变量名；值为域名到 Cookie 头的 JSON 对象。 */
  siteCookiesEnv?: string
}

export const Config: z<Config> = z.object({
  timeoutMs: z.number().step(1).min(1).default(12_000),
  maxBytesMb: z.number().step(1).min(1).default(8),
  userAgent: z.string().default('coridis-bot/0.1'),
  acceptLanguage: z.string().default('zh-CN,zh;q=0.9,en;q=0.8'),
  siteCookiesEnv: z.string().default('CORIDIS_SITE_COOKIES'),
})

/** 注册直连抓取 provider。 */
export function apply(ctx: Context, config: Config): void {
  const cookiesEnv = config.siteCookiesEnv ?? 'CORIDIS_SITE_COOKIES'
  const provider = new HttpFetchProvider({
    timeoutMs: config.timeoutMs ?? 12_000,
    maxBytes: (config.maxBytesMb ?? 8) * 1024 * 1024,
    userAgent: config.userAgent ?? 'coridis-bot/0.1',
    acceptLanguage: config.acceptLanguage ?? 'zh-CN,zh;q=0.9,en;q=0.8',
    siteCookies: parseSiteCookies(process.env[cookiesEnv]),
  })
  ctx.effect(() => ctx.web.registerFetchProvider(provider), 'web-fetch-http:register')
}
