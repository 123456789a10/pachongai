import {
  WebError,
  type WebSearchProvider,
  type WebSearchRequest,
  type WebSearchResult,
  type WebSearchSource,
} from '@coridis/web'
import { postSearch, type TransportOptions } from './transport.js'

export const SERPER_SEARCH_API_PROVIDER_ID = 'serper-search-api'

/** Serper 单次请求的结果上限。 */
const MAX_RESULTS = 100

export interface SerperSearchOptions extends TransportOptions {
  /** 未指定请求上限时的默认条数。 */
  readonly maxResults: number
  /** 国家/地区代码，映射到 `gl`。 */
  readonly gl?: string
  /** 界面语言，映射到 `hl`。 */
  readonly hl?: string
}

/**
 * Serper.dev 的 Google 搜索结果。
 *
 * 接口：`POST {base}/search`，请求体 `{ q, num, gl?, hl? }`，响应 `organic[]`。
 * 只映射 `organic`，忽略答案框、知识图谱与相关搜索。
 */
export class SerperSearchApiProvider implements WebSearchProvider {
  readonly id = SERPER_SEARCH_API_PROVIDER_ID

  constructor(private readonly options: SerperSearchOptions) {}

  available(): boolean {
    return this.options.apiKey.length > 0
  }

  async search(request: WebSearchRequest, signal: AbortSignal): Promise<WebSearchResult> {
    const limit = Math.min(request.maxResults ?? this.options.maxResults, MAX_RESULTS)
    const body: Record<string, unknown> = { q: request.query, num: limit }
    if (this.options.gl) body.gl = this.options.gl
    if (this.options.hl) body.hl = this.options.hl

    const payload = await postSearch(this.options, body, signal)
    if (!isRecord(payload)) {
      throw new WebError('Serper 响应不是 JSON 对象', 'WEB_PROVIDER_INVALID_RESPONSE')
    }

    const organic = Array.isArray(payload.organic) ? payload.organic : []
    const sources: WebSearchSource[] = []
    for (const item of organic) {
      if (!isRecord(item)) continue
      const url = text(item.link)
      if (url === undefined) continue
      sources.push({
        url,
        ...optional('title', text(item.title)),
        ...optional('snippet', text(item.snippet)),
      })
    }

    const bounded = sources.slice(0, limit)
    return { sources: bounded, truncated: sources.length > bounded.length }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function optional<K extends string>(key: K, value: string | undefined): Record<K, string> {
  return (value === undefined ? {} : { [key]: value }) as Record<K, string>
}
