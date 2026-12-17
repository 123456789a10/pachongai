/**
 * 观测桥：把「界面需要的事件」从既有钩子里推导出来，不改内核。
 *
 * 两个来源都是已经存在的扩展点：
 * - `llm/stream` 瀑布：包在外层，逐片转发文本增量
 * - `tools/pre-execute` / `tools/post-execute`：成对记录耗时与结果
 *
 * 这样 agent / tools 两个内核包保持官方形态，界面仍能拿到流式与工具流水。
 *
 * @module @coridis/obs-event-bridge
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ToolCall, ToolResult } from '@coridis/tools'
import type { LlmStreamChunk } from '@coridis/llm'
import { isAuxiliary } from '@coridis/llm'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** 模型输出的文本增量，逐片发出。 */
    'llm/delta'(text: string): void
    /** 单次模型请求的 token 用量；一轮里每步各发一次。 */
    'obs/llm-usage'(usage: { readonly inputTokens: number; readonly outputTokens: number }): void
    /** 单次工具调用开始。 */
    'obs/tool-start'(call: ToolCall): void
    /** 单次工具调用结束，带耗时。 */
    'obs/tool-end'(call: ToolCall, result: ToolResult, durationMs: number): void
  }
}

export const name = 'event-bridge'

export const inject = ['tools']

/** 透传流，同时把每个文本增量与用量帧发出去。 */
async function* tapText(
  stream: AsyncIterable<LlmStreamChunk>,
  emit: (text: string) => void,
  usage: (inputTokens: number, outputTokens: number) => void,
): AsyncIterable<LlmStreamChunk> {
  for await (const chunk of stream) {
    if (chunk.type === 'text-delta' && chunk.text) emit(chunk.text)
    else if (chunk.type === 'usage') usage(chunk.inputTokens, chunk.outputTokens)
    yield chunk
  }
}

export function apply(ctx: Context): void {
  const startedAt = new Map<string, number>()

  ctx.effect(() => {
    const stopPre = ctx.on('tools/pre-execute', (call) => {
      startedAt.set(call.id, Date.now())
      ctx.emit('obs/tool-start', call)
    })
    const stopPost = ctx.on('tools/post-execute', (call, result) => {
      const began = startedAt.get(call.id)
      startedAt.delete(call.id)
      if (began === undefined) return
      ctx.emit('obs/tool-end', call, result, Date.now() - began)
    })
    return () => {
      stopPre()
      stopPost()
      startedAt.clear()
    }
  }, 'event-bridge:tools')

  // 瀑布外层：不改变数据流，只在旁边看一眼。辅助请求（如工具识图）只记用量，
  // 不把它的增量当成主线回复逐字画出去。
  ctx.effect(
    () =>
      ctx.on('llm/stream', (request, signal, next) =>
        tapText(
          next(),
          isAuxiliary(request) ? () => {} : (text) => ctx.emit('llm/delta', text),
          (inputTokens, outputTokens) => ctx.emit('obs/llm-usage', { inputTokens, outputTokens }),
        ),
      ),
    'event-bridge:llm',
  )
}
