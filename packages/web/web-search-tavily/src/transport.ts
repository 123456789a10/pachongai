/**
 * Tavily Search 的 HTTP 传输：鉴权、超时与错误归一。
 * @module @coridis/web-search-tavily/transport
 */

import { WebError } from '@coridis/web'

export const DEFAULT_BASE_URL = 'https://api.tavily.com'
export const SEARCH_PATH = '/search'

export interface TransportOptions {
  readonly apiKey: string
  readonly baseUrl: string
  readonly timeoutMs: number
}

/** 读取错误体里的 message；Tavily 用 `detail`，网关可能用 `error` 或 `message`。 */
async function errorMessage(response: Response): Promise<string> {
  const text = await response.text().catch(() => '')
  try {
    const payload = JSON.parse(text) as {
      detail?: unknown
      message?: unknown
      error?: unknown
    }
    if (typeof payload.detail === 'string') return payload.detail
    if (isRecord(payload.detail) && typeof payload.detail.error === 'string') {
      return payload.detail.error
    }
    if (typeof payload.error === 'string') return payload.error
    if (typeof payload.message === 'string') return payload.message
  } catch {
    // 非 JSON 错误体按原文处理
  }
  const trimmed = text.trim()
  return trimmed.length > 0 ? trimmed.slice(0, 200) : response.statusText
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** 408、429 与 5xx 可以稍后重试；其余 4xx 不重试。 */
function retryable(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

/** 发起一次搜索请求，返回未校验的 JSON。 */
export async function postSearch(
  options: TransportOptions,
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetch(`${options.baseUrl}${SEARCH_PATH}`, {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]),
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${options.apiKey}`,
    },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const detail = await errorMessage(response)
    const hint = retryable(response.status) ? '（可稍后重试）' : ''
    throw new WebError(
      `Tavily ${response.status}：${detail}${hint}`,
      'WEB_PROVIDER_ERROR',
    )
  }

  return await response.json()
}
