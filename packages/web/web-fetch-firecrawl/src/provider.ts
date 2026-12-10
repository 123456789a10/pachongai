import { WebError, type WebFetchProvider, type WebFetchRequest, type WebFetchResult } from '@coridis/web'
import { postScrape, type TransportOptions } from './transport.js'

export const FIRECRAWL_FETCH_PROVIDER_ID = 'firecrawl'

export interface FirecrawlOptions extends TransportOptions {
  /** 本进程最多发起多少次计费抓取；0 表示不限。 */
  readonly maxCalls?: number
}

/** PDF 按页计费，一本年鉴就能吃掉整月配额；这类地址直接拒绝，不发起计费请求。 */
function isPdfUrl(url: string): boolean {
  // 路径与查询串都要看：下载入口常写成 `/get?id=7&name=report.pdf`
  return /\.pdf$/i.test(url.split(/[?#]/)[0] ?? '') || /\.pdf(?:$|[&#])/i.test(url)
}

/**
 * 由 Firecrawl 服务端抓取页面并返回正文或渲染后的 HTML。
 *
 * 接口用 `onlyMainContent` 去掉导航与页脚，因此正文比原始 DOM 干净；
 * 要 HTML 时关掉它，否则拿到的骨架只剩正文区，挑不出列表容器。
 */
export class FirecrawlFetchProvider implements WebFetchProvider {
  readonly id = FIRECRAWL_FETCH_PROVIDER_ID
  private calls = 0
  /** 额度耗尽后置位：402 不会自愈，重试只是白等一次失败。 */
  private exhausted = false

  constructor(private readonly options: FirecrawlOptions) {}

  available(): boolean {
    if (this.exhausted) return false
    if (this.options.apiKey.length === 0) return false
    const max = this.options.maxCalls ?? 0
    return max <= 0 || this.calls < max
  }

  async fetch(request: WebFetchRequest, signal: AbortSignal): Promise<WebFetchResult> {
    if (isPdfUrl(request.url)) {
      throw new WebError(
        'Firecrawl 对 PDF 按页计费，不处理这类地址；请改用其他来源，或只抓该 PDF 所在页面的文字说明',
        'WEB_PROVIDER_ERROR',
      )
    }
    this.calls += 1
    const format = request.format === 'html' ? 'html' : 'markdown'
    let payload: unknown
    try {
      payload = await postScrape(this.options, request.url, { format }, signal)
    } catch (error) {
      // 402 意味着本月额度已用尽，记下来让后续调用直接跳过本后端
      if (error instanceof WebError && error.code === 'WEB_PROVIDER_UNAVAILABLE') this.exhausted = true
      throw error
    }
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
