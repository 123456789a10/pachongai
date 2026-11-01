/**
 * 基于 DeepSeek Search 的搜索后端，注册到 `ctx.web`。
 *
 * 凭据只从环境变量读取。没有凭据时 provider 保持注册但 `available()` 为 false，
 * 由 `ctx.web` 的选择逻辑给出结构化错误。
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
}

export const Config: z<Config> = z.object({
  apiKeyEnv: z.string().default('DEEPSEEK_API_KEY'),
  baseUrlEnv: z.string().default('DEEPSEEK_BASE_URL'),
  maxResults: z.number().step(1).min(1).default(8),
  timeoutMs: z.number().step(1).min(1).default(30_000),
})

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
    const maxResults = request.maxResults ?? this.config.maxResults ?? 8

    const response = await fetch(`${base}/search`, {
      method: 'POST',
      signal: AbortSignal.any([signal, AbortSignal.timeout(this.config.timeoutMs ?? 30_000)]),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ query: request.query, max_results: maxResults }),
    })
    if (!response.ok) {
      throw new Error(`coridis/web-search-deepseek: HTTP ${response.status}`)
    }

    const payload = (await response.json()) as {
      results?: { title?: string; url?: string; snippet?: string; summary?: string }[]
    }
    const sources: WebSearchSource[] = (payload.results ?? []).slice(0, maxResults).map((item) => ({
      title: item.title ?? item.url ?? '(无标题)',
      url: item.url ?? '',
      summary: item.summary ?? item.snippet,
    }))
    return { sources, truncated: (payload.results?.length ?? 0) > sources.length }
  }
}

/** 注册 DeepSeek 搜索 provider。 */
export function apply(ctx: Context, config: Config): void {
  const provider = new DeepSeekSearchProvider(config)
  ctx.effect(() => ctx.web.registerSearchProvider(provider), 'web-search-deepseek:register')
}
