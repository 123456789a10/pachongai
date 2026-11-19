/**
 * DeepSeek Search API 的 provider：一次搜索对应一次直连 HTTP 请求。
 * @module @coridis/web-deepseek-api/provider
 */

import { WebError } from '@coridis/web'
import type {
  WebSearchProvider,
  WebSearchRequest,
  WebSearchResult,
  WebSearchSource,
} from '@coridis/web'
import { postSearch } from './transport.js'

/** 注册到 `ctx.web` 的稳定 id。 */
export const DEEPSEEK_SEARCH_API_PROVIDER_ID = 'deepseek-search-api'

/** `ori_question` 接受的字符上限。 */
const ORIGINAL_QUESTION_MAX_CHARS = 128

export interface DeepSeekSearchApiOptions {
  readonly apiKey?: string
  readonly baseUrl: string
  readonly maxResults: number
  readonly timeoutMs: number
  readonly needContent: boolean
  readonly localization?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** 折叠空白后截到 Search API 接受的长度。 */
function boundQuestion(question: string | undefined): string | undefined {
  const collapsed = question?.replace(/\s+/gu, ' ').trim() ?? ''
  if (collapsed.length === 0) return undefined
  return Array.from(collapsed).slice(0, ORIGINAL_QUESTION_MAX_CHARS).join('')
}

/** 校验并投影 `results[]`；单条缺少 URL 时跳过。 */
export function mapSearchResponse(payload: unknown, limit: number): WebSearchResult {
  if (!isRecord(payload) || !Array.isArray(payload.results)) {
    throw new WebError(
      'DeepSeek Search API 返回了无法识别的响应',
      'WEB_PROVIDER_INVALID_RESPONSE',
    )
  }

  const sources: WebSearchSource[] = []
  for (const item of payload.results) {
    if (!isRecord(item)) continue
    const url = text(item['url'])
    if (!url) continue
    const title = text(item['title'])
    const snippet = text(item['snippet'])
    const summary = text(item['summary'])
    const content = text(item['content'])
    const publishedAt = text(item['date'])
    sources.push({
      url,
      ...title === undefined ? {} : { title },
      ...snippet === undefined ? {} : { snippet },
      ...summary === undefined ? {} : { summary },
      ...content === undefined ? {} : { content },
      ...publishedAt === undefined ? {} : { publishedAt },
    })
  }

  const bounded = sources.slice(0, limit)
  return { sources: bounded, truncated: sources.length > bounded.length }
}

/** DeepSeek Search API provider。 */
export class DeepSeekSearchApiProvider implements WebSearchProvider {
  readonly id = DEEPSEEK_SEARCH_API_PROVIDER_ID

  constructor(private readonly options: DeepSeekSearchApiOptions) {}

  available(): boolean {
    return Boolean(this.options.apiKey)
  }

  async search(request: WebSearchRequest, signal: AbortSignal): Promise<WebSearchResult> {
    if (!this.options.apiKey) {
      throw new WebError('未配置 DeepSeek API Key', 'WEB_PROVIDER_UNAVAILABLE')
    }
    const limit = Math.min(Math.max(request.maxResults ?? this.options.maxResults, 1), 50)
    const question = boundQuestion(request.originalQuestion)
    const localization = request.localization ?? this.options.localization

    const payload = await postSearch(
      {
        apiKey: this.options.apiKey,
        baseUrl: this.options.baseUrl,
        timeoutMs: this.options.timeoutMs,
      },
      {
        query: request.query,
        count: limit,
        need_content: request.includeContent ?? this.options.needContent,
        ...question === undefined ? {} : { ori_question: question },
        ...localization === undefined ? {} : { localization },
      },
      signal,
    )

    return mapSearchResponse(payload, limit)
  }
}
