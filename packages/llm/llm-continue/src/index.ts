/**
 * 截断续写插件：撞到输出上限时把半截正文补完。
 *
 * 单次回复有 `max_tokens` 上限。模型写到一半被截断时，适配器照常发出
 * `finish: 'length'`，而 `agent-loop` 见这一步没有工具调用就把它当成最终答案——
 * 交出去的是一段话说一半的正文，而且没有任何提示。跑分里这就等于「答了但没答完」。
 *
 * 做法是在 `llm/stream` 瀑布里包一层：收到 `finish: 'length'` 就带着已写出的正文
 * 再请求一次，要求接着写，把新内容拼在原文后面。
 *
 * 续写那一次必须用新的 `messages`，而瀑布的 `next()` 会忽略传入参数（它固定转发
 * 原始事件参数），因此只能重新进 `ctx.llm.stream`。请求上挂一个标记，本监听器见到
 * 标记就原样放行，避免自己包自己。
 *
 * 只在「没有工具调用且已写出正文」时续写：工具参数被截断时续写会拼出无法解析
 * 的 JSON，交给 `llm-retry` 的空消息重发处理更合适；正文一个字都没写出时不是「断在
 * 半截」，续写指令会把「上一条被截断、请续写」的交接话术带进正文流，调用方会把模型
 * 的思考过程当成结果。
 *
 * @module @coridis/llm-continue
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@coridis/llm'
import type { LlmMessage, LlmRequest, LlmStreamChunk } from '@coridis/llm'

export const name = 'llm-continue'

export const inject = ['llm']

export interface Config {
  /** 最多续写几轮。每一轮都是一次完整计费请求。 */
  maxContinuations?: number
}

export const Config: z<Config> = z.object({
  maxContinuations: z.number().step(1).min(0).default(2),
})

/** 续写指令：只要求接着写，不要求重述，避免把已有内容重复一遍。 */
const CONTINUE =
  '上一条回复被输出长度上限截断了。请从断掉的地方接着写，直接续写正文，' +
  '不要重复已经写出的内容，也不要重新开头。'

/** 续写请求上的标记：本插件第二次遇到同一个请求时直接放行。 */
const CONTINUING = Symbol('coridis/llm-continue')

export function apply(ctx: Context, config: Config): void {
  const maxContinuations = config.maxContinuations ?? 2
  if (maxContinuations <= 0) return

  ctx.effect(
    () =>
      ctx.on('llm/stream', (request, signal, next) => {
        if ((request as unknown as Record<symbol, unknown>)[CONTINUING]) return next()
        return continueStream(ctx, request, signal, next, maxContinuations)
      }),
    'llm-continue:stream',
  )
}

async function* continueStream(
  ctx: Context,
  request: LlmRequest,
  signal: AbortSignal,
  next: () => AsyncIterable<LlmStreamChunk>,
  maxContinuations: number,
): AsyncIterable<LlmStreamChunk> {
  let text = ''
  let finished = false
  let truncated = false
  let called = false

  for await (const chunk of next()) {
    if (chunk.type === 'text-delta') text += chunk.text
    if (chunk.type === 'tool-call') called = true
    if (chunk.type === 'finish') {
      finished = true
      truncated = chunk.reason === 'length'
      continue
    }
    yield chunk
  }
  // 已经完整收尾就照常结束；工具调用被截断时续写只会拼出坏 JSON，交给重试层处理；
  // 没有写出任何正文时没有断点可接，续写只会把模型自问自答的话术写进结果
  if (!finished || !truncated || called || text.trim().length === 0) {
    if (finished) yield { type: 'finish', reason: 'stop' }
    return
  }

  for (let round = 1; round <= maxContinuations; round += 1) {
    if (signal.aborted) return
    const step = continuation(request, text)
    let nextRound = false
    let closed = false

    for await (const chunk of ctx.llm.stream(step, signal)) {
      if (chunk.type === 'finish') {
        closed = true
        nextRound = chunk.reason === 'length'
        continue
      }
      if (chunk.type === 'text-delta') text += chunk.text
      yield chunk
    }
    if (!closed || !nextRound) {
      yield { type: 'finish', reason: 'stop' }
      return
    }
  }
  yield { type: 'finish', reason: 'length' }
}

/**
 * 拼一次续写请求：把断点附近的正文作为助手消息放回去，再追加一句「接着写」。
 *
 * 只回传尾部，不重发整篇：续写要接的是断点，把整篇再发一遍会把输入费用推到
 * 两倍，而长回答恰恰是这里最可能出现的情况。
 */
function continuation(request: LlmRequest, text: string): LlmRequest {
  const tail = text.slice(Math.max(0, text.length - 400))
  const messages: LlmMessage[] = [
    ...request.messages,
    { role: 'assistant', content: text.length > tail.length ? `……${tail}` : tail },
    { role: 'user', content: CONTINUE },
  ]
  return { ...request, messages, ...{ [CONTINUING]: true } } as LlmRequest
}
