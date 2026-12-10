import { WebError, type WebFetchProvider, type WebFetchRequest, type WebFetchResult } from '@coridis/web'
import { postScrape, type TransportOptions } from './transport.js'

export const FIRECRAWL_FETCH_PROVIDER_ID = 'firecrawl'

export type FirecrawlOptions = TransportOptions

/**
 * 由 Firecrawl 服务端抓取页面并返回正文或渲染后的 HTML。
 *
 * 接口用 `onlyMainContent` 去掉导航与页脚，因此正文比原始 DOM 干净；
 * 要 HTML 时关掉它，否则拿到的骨架只剩正文区，挑不出列表容器。
 */
export class FirecrawlFetchProvider implements WebFetchProvider {
  readonly id = FIRECRAWL_FETCH_PROVIDER_ID

  constructor(private readonly options: FirecrawlOptions) {}

  available(): boolean {
    return this.options.apiKey.length > 0
  }

  async fetch(request: WebFetchRequest, signal: AbortSignal): Promise<WebFetchResult> {
    const format = request.format === 'html' ? 'html' : 'markdown'
    const payload = await postScrape(this.options, request.url, { format }, signal)
    const data = isRecord(payload) && isRecord(payload['data']) ? payload['data'] : undefined
    const text = typeof data?.[format] === 'string' ? (data[format] as string) : undefined
    if (text === undefined) {
      throw new WebError(
        `Firecrawl 响应缺少 data.${format} 字段`,
        'WEB_PROVIDER_INVALID_RESPONSE',
      )
    }
    return {
      url: request.url,
      status: 200,
      contentType: format === 'html' ? 'text/html; charset=utf-8' : 'text/markdown; charset=utf-8',
      text,
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
