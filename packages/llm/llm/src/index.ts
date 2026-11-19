/**
 * LLM Service Definition：消息与流式响应词汇，以及模型适配器接缝（`ctx.llm`）。
 *
 * 其他插件只依赖本包声明的 `LlmAdapter`，不 import 具体 provider。
 * `llm/stream` 是瀑布事件，策略插件可以包裹或替换一次流式调用。
 *
 * @module @coridis/llm
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

declare module '@deepseek-ai/cordis' {
  interface Context {
    llm: LlmRuntime
  }

  interface Events {
    /** 适配器集合变化。@mode emit */
    'llm/adapters-updated'(): void
    /** 包裹一次流式模型调用。监听器必须调用 `next()` 以委托。@mode waterfall */
    'llm/stream'(
      request: LlmRequest,
      signal: AbortSignal,
      next: () => AsyncIterable<LlmStreamChunk>,
    ): AsyncIterable<LlmStreamChunk>
  }
}

export type LlmRole = 'system' | 'user' | 'assistant' | 'tool'

export interface LlmMessage {
  readonly role: LlmRole
  readonly content: string
  /** assistant 消息中由模型发起的工具调用。 */
  readonly toolCalls?: readonly LlmToolCall[]
  /** tool 消息对应的调用 id。 */
  readonly toolCallId?: string
}

export interface LlmToolCall {
  readonly id: string
  readonly name: string
  readonly arguments: unknown
}

/** 一次模型请求。工具声明由提示词组装阶段投影得到。 */
export interface LlmRequest {
  readonly provider: string
  readonly model: string
  readonly messages: readonly LlmMessage[]
  readonly tools?: readonly unknown[]
  readonly maxTokens?: number
  readonly reasoningEffort?: string
}

/** 流式帧。`finish` 是每次流的最后一个帧。 */
export type LlmStreamChunk =
  | { readonly type: 'text-delta'; readonly text: string }
  | { readonly type: 'tool-call'; readonly call: LlmToolCall }
  | { readonly type: 'usage'; readonly inputTokens: number; readonly outputTokens: number }
  | { readonly type: 'finish'; readonly reason: 'stop' | 'tool-calls' | 'length' | 'error' }

/** provider 适配器契约。实现者不得自行重试或吞掉取消。 */
export interface LlmAdapter {
  readonly provider: string
  /** 凭据齐备时才算可用；缺省视为可用。 */
  available?(): boolean
  stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmStreamChunk>
}

export interface Config {
  /** 未显式指定时使用的 provider id。 */
  defaultProvider?: string
}

export const Config: z<Config> = z.object({
  defaultProvider: z.string().default('deepseek'),
})

/** 适配器注册表与流式调用入口。 */
export default class LlmRuntime extends Service {
  static Config = Config

  private readonly adapters = new Map<string, LlmAdapter>()
  readonly defaultProvider: string

  constructor(ctx: Context, config: Config) {
    super(ctx, 'llm')
    this.defaultProvider = config.defaultProvider ?? 'deepseek'
  }

  /** 注册一个适配器。返回 fiber 持有的 disposer。 */
  registerAdapter(adapter: LlmAdapter): () => void {
    if (this.adapters.has(adapter.provider)) {
      throw new Error(`coridis/llm: provider ${adapter.provider} 已注册`)
    }
    this.adapters.set(adapter.provider, adapter)
    this.ctx.emit('llm/adapters-updated')
    return () => {
      this.adapters.delete(adapter.provider)
      this.ctx.emit('llm/adapters-updated')
    }
  }

  /** 选择适配器并发起一次流式调用。 */
  stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmStreamChunk> {
    const provider = request.provider || this.defaultProvider
    const adapter = this.adapters.get(provider)
    if (!adapter) {
      throw new Error(`coridis/llm: 没有 provider ${provider}`)
    }
    return this.ctx.waterfall('llm/stream', { ...request, provider }, signal, () =>
      adapter.stream({ ...request, provider }, signal),
    )
  }

  /** 当前已注册的 provider id；供测试与诊断使用。 */
  listAdapters(): readonly string[] {
    return [...this.adapters.keys()]
  }

  /** 该 provider 是否已配置凭据，可以真正发起调用。 */
  isAvailable(provider: string): boolean {
    const adapter = this.adapters.get(provider)
    if (!adapter) return false
    return adapter.available ? adapter.available() : true
  }
}
