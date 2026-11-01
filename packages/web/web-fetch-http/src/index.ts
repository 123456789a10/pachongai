/**
 * 匿名 HTTP(S) 抓取后端，注册到 `ctx.web`。
 *
 * 只跟随同源重定向，限制响应体大小与解码长度；不伪装浏览器 UA。
 *
 * @module @coridis/web-fetch-http
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { WebFetchProvider, WebFetchRequest, WebFetchResult } from '@coridis/web'

export const name = 'web-fetch-http'

export const inject = ['web']

export const DEFAULT_USER_AGENT = 'coridis/0.1 (+https://github.com/)'

export interface Config {
  /** 响应体字节上限。 */
  maxResponseBytes?: number
  /** 解码后的字符上限。 */
  maxBodyChars?: number
  /** 单次抓取超时（ms）。 */
  timeoutMs?: number
  /** 同源重定向跳数上限。 */
  maxRedirects?: number
  /** 请求 UA。 */
  userAgent?: string
}

export const Config: z<Config> = z.object({
  maxResponseBytes: z.number().step(1).min(1).default(5_000_000),
  maxBodyChars: z.number().step(1).min(1).default(100_000),
  timeoutMs: z.number().step(1).min(1).default(30_000),
  maxRedirects: z.number().step(1).min(0).default(5),
  userAgent: z.string().default(DEFAULT_USER_AGENT),
})

/** HTTP 抓取提供者。 */
export class HttpFetchProvider implements WebFetchProvider {
  readonly id = 'http'

  constructor(private readonly config: Config) {}

  available(): boolean {
    return true
  }

  async fetch(request: WebFetchRequest, signal: AbortSignal): Promise<WebFetchResult> {
    const timeout = AbortSignal.timeout(this.config.timeoutMs ?? 30_000)
    const combined = AbortSignal.any([signal, timeout])

    let url = new URL(request.url)
    const origin = url.origin
    let response = await this.request(url, combined)

    let redirects = 0
    while (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) break
      if (redirects >= (this.config.maxRedirects ?? 5)) {
        throw new Error(`重定向次数超过上限：${request.url}`)
      }
      const next = new URL(location, url)
      if (next.origin !== origin) {
        throw new Error(`拒绝跨源重定向：${next.origin}`)
      }
      url = next
      redirects += 1
      response = await this.request(url, combined)
    }

    const buffer = await response.arrayBuffer()
    const limit = this.config.maxResponseBytes ?? 5_000_000
    if (buffer.byteLength > limit) {
      throw new Error(`响应体过大（${buffer.byteLength} 字节，上限 ${limit}）`)
    }

    const raw = new TextDecoder('utf-8').decode(buffer)
    const text = raw.length > (this.config.maxBodyChars ?? 100_000)
      ? raw.slice(0, this.config.maxBodyChars)
      : raw

    return {
      url: url.href,
      status: response.status,
      contentType: response.headers.get('content-type') ?? undefined,
      text,
    }
  }

  private request(url: URL, signal: AbortSignal): Promise<Response> {
    return fetch(url, {
      redirect: 'manual',
      signal,
      headers: {
        accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
        'user-agent': this.config.userAgent ?? DEFAULT_USER_AGENT,
      },
    })
  }
}

/** 注册 HTTP 抓取 provider。 */
export function apply(ctx: Context, config: Config): void {
  const provider = new HttpFetchProvider(config)
  ctx.effect(() => ctx.web.registerFetchProvider(provider), 'web-fetch-http:register')
}
