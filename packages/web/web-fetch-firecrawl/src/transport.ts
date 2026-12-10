/**
 * Firecrawl 抓取接口的 HTTP 传输：鉴权、超时与错误归一。
 *
 * 与 DeepSeek Fetch 一样是「把 URL 交给服务端，拿回 Markdown」，区别在请求体：
 * Firecrawl 用 `formats` 声明要哪些产物，只有要 `html` 时才会带回标签。
 *
 * @module @coridis/web-fetch-firecrawl/transport
 */

import { WebError } from '@coridis/web'

export const DEFAULT_BASE_URL = 'https://api.firecrawl.dev'
export const SCRAPE_PATH = '/v2/scrape'

export interface TransportOptions {
  readonly apiKey: string
  readonly baseUrl: string
  readonly timeoutMs: number
}

export interface ScrapeOptions {
  /** 要 Markdown 正文，还是渲染后的 HTML（结构骨架需要）。 */
  readonly format: 'markdown' | 'html'
}

/** 读取 Firecrawl 错误体里的 message；读不到就退回原文。 */
async function errorMessage(response: Response): Promise<string> {
  const text = await response.text().catch(() => '')
  try {
    const payload = JSON.parse(text) as { error?: unknown; detail?: unknown }
    const detail = payload.error ?? payload.detail
    if (typeof detail === 'string' && detail) return detail
  } catch {
    // 非 JSON 错误体按原文处理
  }
  const trimmed = text.trim()
  return trimmed.length > 0 ? trimmed.slice(0, 200) : response.statusText
}

/** 408、429 与 5xx 可以稍后重试；其余 4xx（含 402 余额不足）不重试。 */
function retryable(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

/** 发起一次抓取请求，返回未校验的 JSON。 */
export async function postScrape(
  options: TransportOptions,
  url: string,
  scrape: ScrapeOptions,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetch(`${options.baseUrl}${SCRAPE_PATH}`, {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]),
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${options.apiKey}`,
    },
    body: JSON.stringify({
      url,
      formats: [scrape.format],
      // 正文只要主内容区，省掉导航与页脚；HTML 则要整页，否则骨架里挑不出
      // 列表容器与分页这些位于正文区之外的节点
      onlyMainContent: scrape.format === 'markdown',
    }),
  })

  if (!response.ok) {
    const detail = await errorMessage(response)
    const hint = retryable(response.status) ? '（可稍后重试）' : ''
    // 402 是余额不足：额度按账号计，重试不会自愈，要能让 provider 记住并退出选择
    const code = response.status === 402 ? 'WEB_PROVIDER_UNAVAILABLE' : 'WEB_PROVIDER_ERROR'
    throw new WebError(`Firecrawl ${response.status}：${detail}${hint}`, code)
  }

  return await response.json()
}
