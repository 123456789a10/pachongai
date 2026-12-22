/**
 * 模型请求重试插件：在 `llm/stream` 瀑布外包一层带上限的退避重试。
 *
 * 适配器契约禁止自行重试（见 `@coridis/llm` 的 `LlmAdapter`），重试因此只能落在
 * 瀑布这一层——它是官方给策略插件预留的包裹点。
 *
 * 只重试「首帧之前的传输故障」：连接被对端关闭、握手或响应头超时、5xx 与 429。
 * 一旦已经产出过帧就立刻透传，重发会重复已经显示的文本；信号中止时抛出的是取消，
 * 也不重试。其余异常（鉴权失败、参数错误）重试没有意义，直接抛出。
 *
 * 网关偶尔会以 200 返回一条空消息：既没有正文，也没有工具调用。这不是故障帧，
 * 却让本轮直接结束、交不出答案，因此同样按「未产出内容」重发一次。
 *
 * @module @coridis/llm-retry
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { describeError, type LlmStreamChunk } from '@coridis/llm'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** 一次模型请求即将重试。@mode emit */
    'llm/retry'(info: {
      attempt: number
      maxAttempts: number
      delayMs: number
      provider: string
      reason: string
    }): void
  }
}

export const name = 'llm-retry'

export interface Config {
  /** 单次请求的总尝试次数，含首次。1 表示不重试。 */
  maxAttempts?: number
  /** 首次重试前的等待时间（ms），之后每次翻倍。 */
  baseDelayMs?: number
  /** 单次等待的上限（ms）。 */
  maxDelayMs?: number
}

export const Config: z<Config> = z.object({
  maxAttempts: z.number().step(1).min(1).default(3),
  baseDelayMs: z.number().step(1).min(0).default(1_000),
  maxDelayMs: z.number().step(1).min(0).default(8_000),
})

/** 值得重试的传输故障：链路抖动、对端提前关闭、网关超时。 */
const RETRYABLE_CODES = new Set([
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'EPIPE',
  'ETIMEDOUT',
  'EAI_AGAIN',
])

/** 沿 `cause` 链找传输错误码；HTTP 层失败则看状态码。 */
export function isRetryable(error: unknown): boolean {
  for (let node: unknown = error, depth = 0; node instanceof Error && depth < 6; depth += 1) {
    const code = (node as { code?: unknown }).code
    if (typeof code === 'string' && RETRYABLE_CODES.has(code)) return true
    const status = /\bHTTP (5\d\d|429)\b/.exec(node.message)
    if (status) return true
    node = node.cause
  }
  return false
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason ?? new Error('aborted'))
      },
      { once: true },
    )
  })
}

export function apply(ctx: Context, config: Config): void {
  const maxAttempts = config.maxAttempts ?? 3
  const baseDelayMs = config.baseDelayMs ?? 1_000
  const maxDelayMs = config.maxDelayMs ?? 8_000
  if (maxAttempts <= 1) return

  ctx.effect(
    () =>
      ctx.on('llm/stream', (request, signal, next) =>
        retryStream(request.provider, signal, next),
      ),
    'llm-retry:stream',
  )
  async function* retryStream(
    provider: string,
    signal: AbortSignal,
    next: () => AsyncIterable<LlmStreamChunk>,
  ): AsyncIterable<LlmStreamChunk> {
    for (let attempt = 1; ; attempt += 1) {
      let produced = false
      // 正文与工具调用即时透传，流式显示不受影响；只把 `usage` 与 `finish` 压到末尾，
      // 这样空返回的那次不会先记一笔用量、也不会先报一次结束。
      const tail: LlmStreamChunk[] = []
      try {
        for await (const chunk of next()) {
          if (chunk.type === 'text-delta' ? chunk.text : chunk.type === 'tool-call') produced = true
          if (chunk.type === 'usage' || chunk.type === 'finish') tail.push(chunk)
          else yield chunk
        }
        if (!produced && !signal.aborted && attempt < maxAttempts) {
          const delayMs = Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs)
          ctx.emit('llm/retry', {
            attempt,
            maxAttempts,
            delayMs,
            provider,
            reason: '模型返回了空消息',
          })
          await sleep(delayMs, signal)
          continue
        }
        yield* tail
        return
      } catch (error) {
        if (produced || signal.aborted || attempt >= maxAttempts || !isRetryable(error)) {
          // 失败退场前先把已收到的 usage 交出：已经花掉的 token 不该因为本次尝试失败或取消就从统计里消失。
          yield* tail.filter((chunk) => chunk.type === 'usage')
          throw error
        }
        const delayMs = Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs)
        ctx.emit('llm/retry', {
          attempt,
          maxAttempts,
          delayMs,
          provider,
          reason: describeError(error),
        })
        await sleep(delayMs, signal)
      }
    }
  }
}
