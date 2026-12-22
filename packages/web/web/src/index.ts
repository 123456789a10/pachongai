/**
 * Web Service Definition：搜索与抓取的 provider 注册、选择与统一错误（`ctx.web`）。
 *
 * 一个 provider 只注册，不拥有服务。选择在每次调用时解析：
 * 配置了 id 就用它；未配置时必须有且仅有一个可用 provider。
 *
 * @module @coridis/web
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
export { parseSiteCookies, siteCookieFor, hostMatches, type SiteCookie } from './cookies.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    web: WebRuntime
  }

  interface Events {
    /**
     * 某站点被 robots.txt 整站禁止抓取，供检索结果标注来源。
     * `host` 为主机名，`pattern` 为命中的规则。@mode emit
     */
    'web/site-disallowed'(host: string, pattern: string): void
  }
}

export interface WebSearchRequest {
  readonly query: string
  /** 结果条数上限；provider 按自身能力映射，例如 DeepSeek 的 `count`。 */
  readonly maxResults?: number
  /** 触发搜索的用户原始问题，映射到 DeepSeek 的 `ori_question`。 */
  readonly originalQuestion?: string
  /** 本地化偏好的 IP 地址，映射到 DeepSeek 的 `localization`。 */
  readonly localization?: string
  /** 是否请求网页正文，映射到 DeepSeek 的 `need_content`。 */
  readonly includeContent?: boolean
  /** 指定本次使用的搜索后端，覆盖全局配置。 */
  readonly provider?: string
}

export interface WebSearchSource {
  readonly url: string
  readonly title?: string
  /** 展示用短摘要。 */
  readonly snippet?: string
  /** 模型阅读用长摘要，消费方负责截断。 */
  readonly summary?: string
  /** 仅在 `includeContent` 为 true 时由 provider 填充。 */
  readonly content?: string
  /** provider 给出的发布时间，RFC 3339 字符串。 */
  readonly publishedAt?: string
}

export interface WebSearchResult {
  /** provider 生成的答案或总结；DeepSeek Search API 不返回。 */
  readonly content?: string
  readonly sources: readonly WebSearchSource[]
  /** 截断到 `maxResults` 时为 true。 */
  readonly truncated: boolean
}

/** 交互渲染动作：只做确定性的公开内容展开（点击 / 滚动 / 等待），不做反爬对抗。 */
export interface WebFetchAction {
  /** `click` 点击选择器命中的首个元素；`scroll` 滚动到底触发懒加载；`wait` 等待。 */
  readonly type: 'click' | 'scroll' | 'wait'
  /** `click` 用的 CSS 选择器。 */
  readonly selector?: string
  /** 重复次数：点击默认 1（上限 10），滚动默认 3（上限 20）。 */
  readonly times?: number
  /** 每次动作后的等待（ms），给 DOM 更新与异步请求留时间。 */
  readonly waitMs?: number
}

export interface WebFetchRequest {
  readonly url: string
  /** 指定本次使用的抓取后端，覆盖全局配置；用于按需切换静态抓取与渲染。 */
  readonly provider?: string
  /**
   * 期望的产物。`text`（默认）要清洗后的正文，`html` 要渲染后的原始标签。
   * 只有能同时产出两者的后端（如 Firecrawl）才需要区分；其余后端按自身能力返回，
   * 消费者据 `contentType` 判断拿到的是什么。
   */
  readonly format?: 'text' | 'html'
  /**
   * 交互渲染动作（隐藏 DOM 展开）。只有本机 Chrome 等支持 DevTools 协议的后端会执行；
   * 不支持的后端忽略该字段。
   */
  readonly actions?: readonly WebFetchAction[]
}

export interface WebFetchResult {
  readonly url: string
  readonly status: number
  readonly contentType?: string
  readonly text: string
  /** 跟随重定向后的真实落点；后端不跟随重定向时可以省略。 */
  readonly finalUrl?: string
  /**
   * 抓到的是一张图片时的内容：字节以 base64 给出，`text` 为空。
   * 识图由消费方（`web_fetch`）拿去调模型，接缝本身不做 OCR。
   */
  readonly image?: { readonly mediaType: string; readonly data: string }
}

/** 搜索后端契约。`available()` 必须无副作用，用于调用前选择。 */
export interface WebSearchProvider {
  readonly id: string
  available(): boolean
  search(request: WebSearchRequest, signal: AbortSignal): Promise<WebSearchResult>
}

/** 抓取后端契约。 */
export interface WebFetchProvider {
  readonly id: string
  available(): boolean
  fetch(request: WebFetchRequest, signal: AbortSignal): Promise<WebFetchResult>
}

export type WebErrorCode =
  | 'WEB_PROVIDER_CONFIGURED_MISSING'
  | 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE'
  | 'WEB_PROVIDER_AMBIGUOUS'
  | 'WEB_PROVIDER_UNAVAILABLE'
  | 'WEB_DUPLICATE_PROVIDER'
  | 'WEB_PROVIDER_ERROR'
  | 'WEB_PROVIDER_INVALID_RESPONSE'

export class WebError extends Error {
  constructor(message: string, readonly code: WebErrorCode) {
    super(message)
    this.name = 'WebError'
  }
}

export interface Config {
  /** 优先使用的搜索 provider id；缺省时自动选择唯一可用者。 */
  searchProvider?: string
  /** 固定使用的抓取 provider id；缺省时自动选择唯一可用者。 */
  fetchProvider?: string
  /** 搜索失败后是否改用其他可用后端；默认开启。 */
  searchFallback?: boolean
  /**
   * 同一 (后端, 格式, URL) 的抓取结果缓存条数；0 关闭。
   *
   * 模型改一次选择器就要重抓同一页，远端后端按次计费，重复抓取是纯浪费。
   */
  fetchCacheSize?: number
}

export const Config: z<Config> = z.object({
  searchProvider: z.string(),
  fetchProvider: z.string(),
  searchFallback: z.boolean().default(true),
  fetchCacheSize: z.number().step(1).min(0).default(64),
})

/** Web 能力服务。 */
export default class WebRuntime extends Service {
  static Config = Config

  private readonly searches = new Map<string, WebSearchProvider>()
  private readonly fetches = new Map<string, WebFetchProvider>()
  /** 已完成的抓取结果，键为「后端 + 格式 + 交互动作 + URL」；LRU 由 Map 的插入序维护。 */
  private readonly cache = new Map<string, WebFetchResult>()
  private readonly config: Config

  constructor(ctx: Context, config: Config) {
    super(ctx, 'web')
    this.config = config
  }

  registerSearchProvider(provider: WebSearchProvider): () => void {
    if (this.searches.has(provider.id)) {
      throw new WebError(`搜索 provider ${provider.id} 重复注册`, 'WEB_DUPLICATE_PROVIDER')
    }
    this.searches.set(provider.id, provider)
    return () => this.searches.delete(provider.id)
  }

  registerFetchProvider(provider: WebFetchProvider): () => void {
    if (this.fetches.has(provider.id)) {
      throw new WebError(`抓取 provider ${provider.id} 重复注册`, 'WEB_DUPLICATE_PROVIDER')
    }
    this.fetches.set(provider.id, provider)
    return () => this.fetches.delete(provider.id)
  }

  /** 当前注册的搜索 provider，按注册顺序；供需要自行编排多个后端的消费者使用。 */
  searchProviders(): readonly WebSearchProvider[] {
    return [...this.searches.values()]
  }

  /** 当前注册的抓取 provider，按注册顺序；消费者据此决定是否换后端重试。 */
  fetchProviders(): readonly WebFetchProvider[] {
    return [...this.fetches.values()]
  }

  /** 配置指定的默认抓取后端 id；未配置时为 undefined，由 `fetch` 在调用时选择。 */
  defaultFetchProvider(): string | undefined {
    return this.config.fetchProvider
  }

  async search(request: WebSearchRequest, signal: AbortSignal): Promise<WebSearchResult> {
    const candidates = this.searchCandidates(request.provider ?? this.config.searchProvider)
    const errors: unknown[] = []

    for (const provider of candidates) {
      try {
        const result = await provider.search(request, signal)
        return this.bound(result, request.maxResults)
      } catch (error) {
        // 调用方取消时不换后端：换一个继续跑只会延长一次已被放弃的请求。
        if (signal.aborted) throw error
        errors.push(error)
        if (this.config.searchFallback === false) throw error
      }
    }

    if (errors.length === 1) throw errors[0]
    throw new AggregateError(
      errors,
      `所有可用的搜索后端都失败：${candidates.map((provider) => provider.id).join(', ')}`,
    )
  }

  /** 首选后端在前，其余可用后端作为失败切换候选。 */
  private searchCandidates(configured: string | undefined): readonly WebSearchProvider[] {
    if (configured) {
      const primary = this.searches.get(configured)
      if (!primary) {
        throw new WebError(`配置的 search provider 不存在：${configured}`, 'WEB_PROVIDER_CONFIGURED_MISSING')
      }
      if (!primary.available()) {
        throw new WebError(`配置的 search provider 不可用：${configured}`, 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE')
      }
      if (this.config.searchFallback === false) return [primary]
      return [
        primary,
        ...[...this.searches.values()].filter(
          (provider) => provider !== primary && provider.available(),
        ),
      ]
    }

    const usable = [...this.searches.values()].filter((provider) => provider.available())
    if (usable.length === 1) return usable
    if (usable.length === 0) {
      throw new WebError('没有可用的 search provider', 'WEB_PROVIDER_UNAVAILABLE')
    }
    throw new WebError(
      `存在多个可用的 search provider（${usable.map((provider) => provider.id).join(', ')}），请显式配置`,
      'WEB_PROVIDER_AMBIGUOUS',
    )
  }

  /** 上限由接缝统一执行：provider 可以按自己的 API 做优化，但漏掉时结果仍然有界。 */
  private bound(result: WebSearchResult, limit: number | undefined): WebSearchResult {
    if (limit === undefined || result.sources.length <= limit) return result
    return { ...result, sources: result.sources.slice(0, limit), truncated: true }
  }

  async fetch(request: WebFetchRequest, signal: AbortSignal): Promise<WebFetchResult> {
    const provider = this.pick('fetch', request.provider ?? this.config.fetchProvider, this.fetches)
    const key = `${provider.id}\u0000${request.format ?? 'text'}\u0000${
      request.actions?.length ? JSON.stringify(request.actions) : ''
    }\u0000${request.url}`
    const cached = this.cache.get(key)
    if (cached) {
      // 命中后移到队尾，保证淘汰的是最久未用的那条
      this.cache.delete(key)
      this.cache.set(key, cached)
      return cached
    }

    const result = await provider.fetch(request, signal)
    const limit = this.config.fetchCacheSize ?? 64
    if (limit > 0) {
      this.cache.set(key, result)
      while (this.cache.size > limit) {
        const oldest = this.cache.keys().next()
        if (oldest.done) break
        this.cache.delete(oldest.value)
      }
    }
    return result
  }

  private pick<T extends { id: string; available(): boolean }>(
    kind: 'search' | 'fetch',
    configured: string | undefined,
    table: Map<string, T>,
  ): T {
    if (configured) {
      const provider = table.get(configured)
      if (!provider) {
        throw new WebError(`配置的 ${kind} provider 不存在：${configured}`, 'WEB_PROVIDER_CONFIGURED_MISSING')
      }
      if (!provider.available()) {
        throw new WebError(`配置的 ${kind} provider 不可用：${configured}`, 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE')
      }
      return provider
    }
    const usable = [...table.values()].filter((provider) => provider.available())
    if (usable.length === 1) return usable[0]!
    if (usable.length === 0) {
      throw new WebError(`没有可用的 ${kind} provider`, 'WEB_PROVIDER_UNAVAILABLE')
    }
    throw new WebError(
      `存在多个可用的 ${kind} provider（${usable.map((p) => p.id).join(', ')}），请显式配置`,
      'WEB_PROVIDER_AMBIGUOUS',
    )
  }
}
