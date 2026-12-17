import { type WebFetchProvider, type WebFetchRequest, type WebFetchResult } from '@coridis/web'
import { fetchHttp, type HttpOptions } from './transport.js'

export const HTTP_FETCH_PROVIDER_ID = 'http'

export type HttpFetchOptions = HttpOptions

/**
 * 直连抓取：自己发 HTTP 请求并解码，不经过远端渲染服务。
 *
 * 中文政府站与新闻站大多是服务端渲染，直连就能拿到完整 HTML，实测
 * 73～733 ms，比远端渲染快一个量级且零成本。它拿不到依赖 JS 渲染的内容，
 * 那类页面由 `firecrawl` / `chrome` 兜底。
 */
export class HttpFetchProvider implements WebFetchProvider {
  readonly id = HTTP_FETCH_PROVIDER_ID

  constructor(private readonly options: HttpFetchOptions) {}

  available(): boolean {
    return true
  }

  async fetch(request: WebFetchRequest, signal: AbortSignal): Promise<WebFetchResult> {
    const result = await fetchHttp(request.url, this.options, signal)
    return {
      url: request.url,
      status: result.status,
      contentType: result.contentType,
      text: result.text,
      finalUrl: result.finalUrl,
      ...(result.image ? { image: result.image } : {}),
    }
  }
}
