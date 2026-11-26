/**
 * Serper Search 的 HTTP 传输：鉴权、超时与错误归一。
 * @module @coridis/web-search-serper/transport
 */

import { WebError } from '@coridis/web'

export const DEFAULT_BASE_URL = 'https://google.serper.dev'
export const SEARCH_PATH = '/search'

export interface TransportOptions {
  readonly apiKey: string
  readonly baseUrl: string
  readonly timeoutMs: number
}

/** 读取错误体里的 message；Serper 用 `message`，个别网关用 `error.message`。 */
async function errorMessage(response: Response): Promise<string> {
  const text = await response.text().catch(() => '')
  try {
    const payload = JSON.parse(text) as {
      message?: unknown
      error?: { message?: unknown }
    }
    if (typeof payload.error?.message === 'string') return payload.error.message
    if (typeof payload.message === 'string') return payload.message
  } catch {
    // 非 JSON 错误体按原文处理
  }
  const trimmed = text.trim()
  return trimmed.length > 0 ? trimmed.slice(0, 200) : response.statusText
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
      'x-api-key': options.apiKey,
    },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const detail = await errorMessage(response)
    const hint = retryable(response.status) ? '（可稍后重试）' : ''
    throw new WebError(
      `Serper ${response.status}：${detail}${hint}`,
      'WEB_PROVIDER_ERROR',
    )
  }

  return await response.json()
}
