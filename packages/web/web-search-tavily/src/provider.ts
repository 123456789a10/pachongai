import {
  WebError,
  type WebSearchProvider,
  type WebSearchRequest,
  type WebSearchResult,
  type WebSearchSource,
} from '@coridis/web'
import { postSearch, type TransportOptions } from './transport.js'

export const TAVILY_SEARCH_API_PROVIDER_ID = 'tavily-search-api'

/** Tavily 单次请求的结果上限。 */
const MAX_RESULTS = 20

export type TavilySearchDepth = 'basic' | 'advanced' | 'fast' | 'ultra-fast'

export interface TavilySearchOptions extends TransportOptions {
  /** 未指定请求上限时的默认条数。 */
  readonly maxResults: number
  /** 检索深度，影响延迟与计费。 */
  readonly searchDepth: TavilySearchDepth
  /** 检索主题：general、news、finance。 */
  readonly topic?: string
}

/**
 * Tavily 的联网搜索结果。
 *
 * 接口：`POST {base}/search`，请求体 `{ query, max_results, search_depth, ... }`，
 * 响应 `results[]` 带 title / url / content / score / raw_content。
 * `include_raw_content` 只在请求正文时打开。
 */
export class TavilySearchApiProvider implements WebSearchProvider {
  readonly id = TAVILY_SEARCH_API_PROVIDER_ID

  constructor(private readonly options: TavilySearchOptions) {}

  available(): boolean {
    return this.options.apiKey.length > 0
  }

  async search(request: WebSearchRequest, signal: AbortSignal): Promise<WebSearchResult> {
    const limit = Math.min(request.maxResults ?? this.options.maxResults, MAX_RESULTS)
    const body: Record<string, unknown> = {
      query: request.query,
      max_results: limit,
      search_depth: this.options.searchDepth,
    }
    if (this.options.topic) body.topic = this.options.topic
    if (request.includeContent === true) body.include_raw_content = true

    const payload = await postSearch(this.options, body, signal)
    if (!isRecord(payload)) {
      throw new WebError('Tavily 响应不是 JSON 对象', 'WEB_PROVIDER_INVALID_RESPONSE')
    }

    const results = Array.isArray(payload.results) ? payload.results : []
    const sources: WebSearchSource[] = []
    for (const item of results) {
      if (!isRecord(item)) continue
      const url = text(item.url)
      if (url === undefined) continue
      const excerpt = text(item.content)
      const raw = request.includeContent === true ? text(item.raw_content) : undefined
      sources.push({
        url,
        ...optional('title', text(item.title)),
        ...optional('snippet', excerpt),
        ...optional('content', raw),
      })
    }

    const bounded = sources.slice(0, limit)
    return {
      ...optional('content', text(payload.answer)),
      sources: bounded,
      truncated: sources.length > bounded.length,
    }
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
