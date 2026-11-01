/**
 * 基于 DeepSeek 搜索 API 的后端，注册到 `ctx.web`。
 *
 * 接口：`POST {base}/v1/tools/search`，请求体 `{ query, count }`，
 * 响应 `results[]` 里带 title / url / snippet / summary。
 * 凭据只从环境变量读取；没有凭据时 provider 保持注册但 `available()` 为 false。
 *
 * @module @coridis/web-search-deepseek
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { WebSearchProvider, WebSearchRequest, WebSearchResult, WebSearchSource } from '@coridis/web'

export const name = 'web-search-deepseek'

export const inject = ['web']

export interface Config {
  /** 读取 API key 的环境变量名。 */
  apiKeyEnv?: string
  /** 读取 base URL 的环境变量名。 */
  baseUrlEnv?: string
  /** 单次搜索的结果上限。 */
  maxResults?: number
  /** 单次搜索超时（ms）。 */
  timeoutMs?: number
  /** 是否请求正文（会显著增大响应）。 */
  needContent?: boolean
}

export const Config: z<Config> = z.object({
  apiKeyEnv: z.string().default('DEEPSEEK_API_KEY'),
  baseUrlEnv: z.string().default('DEEPSEEK_BASE_URL'),
  maxResults: z.number().step(1).min(1).default(8),
  timeoutMs: z.number().step(1).min(1).default(30_000),
  needContent: z.boolean().default(false),
})

interface SearchItem {
  title?: string
  url?: string
  snippet?: string
  summary?: string
  content?: string
  site_name?: string | null
  date?: string | null
}

/** DeepSeek 搜索提供者。 */
export class DeepSeekSearchProvider implements WebSearchProvider {
  readonly id = 'deepseek'

  constructor(private readonly config: Config) {}

  private get apiKey(): string | undefined {
    return process.env[this.config.apiKeyEnv ?? 'DEEPSEEK_API_KEY']?.trim() || undefined
  }

  available(): boolean {
    return Boolean(this.apiKey)
  }

  async search(request: WebSearchRequest, signal: AbortSignal): Promise<WebSearchResult> {
    const apiKey = this.apiKey
    if (!apiKey) throw new Error('coridis/web-search-deepseek: 未配置 DEEPSEEK_API_KEY')

    const base = (process.env[this.config.baseUrlEnv ?? 'DEEPSEEK_BASE_URL']?.trim()
      || 'https://api.deepseek.com').replace(/\/+$/, '')
    const count = Math.min(request.maxResults ?? this.config.maxResults ?? 8, 50)

    const response = await fetch(`${base}/v1/tools/search`, {
      method: 'POST',
      signal: AbortSignal.any([signal, AbortSignal.timeout(this.config.timeoutMs ?? 30_000)]),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ query: request.query, count, need_content: this.config.needContent ?? false }),
    })

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`coridis/web-search-deepseek: HTTP ${response.status} ${detail.slice(0, 200)}`)
    }

    const payload = (await response.json()) as { results?: SearchItem[] }
    const items = payload.results ?? []
    const sources: WebSearchSource[] = items.slice(0, count).map((item) => ({
      title: item.title || item.site_name || item.url || '(无标题)',
      url: item.url ?? '',
      summary: item.summary || item.snippet,
    }))
    return { sources, truncated: items.length > sources.length }
  }
}

/** 注册 DeepSeek 搜索 provider。 */
export function apply(ctx: Context, config: Config): void {
  const provider = new DeepSeekSearchProvider(config)
  ctx.effect(() => ctx.web.registerSearchProvider(provider), 'web-search-deepseek:register')
}
