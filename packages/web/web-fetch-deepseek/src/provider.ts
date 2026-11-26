import { WebError, type WebFetchProvider, type WebFetchRequest, type WebFetchResult } from '@coridis/web'
import { postFetch, type TransportOptions } from './transport.js'

export const DEEPSEEK_FETCH_API_PROVIDER_ID = 'deepseek-fetch-api'

export type DeepSeekFetchApiOptions = TransportOptions

/**
 * 由 DeepSeek 服务端抓取公网页面并返回正文。
 *
 * 接口只返回 `content`（页面 Markdown），不报告目标站状态码与最终 URL；
 * 无可用内容时接口直接报错，因此成功即视为按请求 URL 取到了页面。
 */
export class DeepSeekFetchApiProvider implements WebFetchProvider {
  readonly id = DEEPSEEK_FETCH_API_PROVIDER_ID

  constructor(private readonly options: DeepSeekFetchApiOptions) {}

  available(): boolean {
    return this.options.apiKey.length > 0
  }

  async fetch(request: WebFetchRequest, signal: AbortSignal): Promise<WebFetchResult> {
    const payload = await postFetch(this.options, { url: request.url }, signal)
    if (!isRecord(payload) || typeof payload.content !== 'string') {
      throw new WebError(
        'DeepSeek Fetch API 响应缺少 content 字段',
        'WEB_PROVIDER_INVALID_RESPONSE',
      )
    }
    return {
      url: request.url,
      status: 200,
      contentType: 'text/markdown; charset=utf-8',
      text: payload.content,
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
