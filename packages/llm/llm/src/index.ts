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

/** 用户消息里的图片。`data` 是 base64 内容，不带 `data:` 前缀。 */
export interface LlmImagePart {
  readonly type: 'image'
  readonly mediaType: string
  readonly data: string
}

/** 文本块。纯文本消息可以只写字符串，需要图文混排时才用块数组。 */
export interface LlmTextPart {
  readonly type: 'text'
  readonly text: string
}

export type LlmPart = LlmTextPart | LlmImagePart

export interface LlmMessage {
  readonly role: LlmRole
  /**
   * 消息正文。字符串是纯文本的简写；块数组用于图文混排。
   * 工具结果与助手回复始终是字符串，只有用户消息会带图片。
   */
  readonly content: string | readonly LlmPart[]
  /** assistant 消息中由模型发起的工具调用。 */
  readonly toolCalls?: readonly LlmToolCall[]
  /** tool 消息对应的调用 id。 */
  readonly toolCallId?: string
}

/** 取消息里的纯文本部分；忽略图片。 */
export function messageText(content: LlmMessage['content']): string {
  if (typeof content === 'string') return content
  return content.filter((part) => part.type === 'text').map((part) => part.text).join('\n')
}

/** 消息里是否带图片。适配器据此决定要不要走多模态分支。 */
export function hasImage(content: LlmMessage['content']): boolean {
  return typeof content !== 'string' && content.some((part) => part.type === 'image')
}

/** 辅助请求标记：插件自己发起的读图等调用，不属于主线对话流。 */
const AUXILIARY = Symbol.for('coridis/llm:auxiliary')

/** 给请求打上辅助标记；界面据此不把它的增量当成助手回复展示，用量仍照常累计。 */
export function markAuxiliary(request: LlmRequest): LlmRequest {
  return Object.assign({}, request, { [AUXILIARY]: true })
}

/** 该请求是否是插件自己发起的辅助调用。 */
export function isAuxiliary(request: LlmRequest): boolean {
  return Boolean((request as unknown as Record<symbol, unknown>)[AUXILIARY])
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

/**
 * 把异常连同 `cause` 链渲染成一行可读文本。
 *
 * undici 在拿到任何 HTTP 响应之前失败时只抛 `TypeError: fetch failed`，
 * 真正的 DNS、连接重置或超时原因留在 `cause` 里；只显示外层消息会让用户
 * 无从排查。这里只用于诊断展示，调用方不得解析返回的文本。
 */
export function describeError(value: unknown, depth = 0): string {
  if (!(value instanceof Error)) {
    try {
      return String(value)
    } catch {
      return '不可渲染的异常'
    }
  }
  const head = value.message || value.name
  const cause = value.cause
  if (cause === undefined || cause === null || depth >= 4) return head
  const tail = describeError(cause, depth + 1)
  return tail === head ? head : `${head}: ${tail}`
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
    const inner = this.ctx.waterfall('llm/stream', { ...request, provider }, signal, () =>
      adapter.stream({ ...request, provider }, signal),
    )
    // 取第一个帧之前就可能抛出（DNS、连接拒绝、TLS 失败），且信号已中止时
    // 抛出的只是取消，不是故障：这两种情况都原样透传，不套一层错误。
    if (signal.aborted) return inner
    return (async function* () {
      try {
        yield* inner
      } catch (error) {
        if (signal.aborted || !(error instanceof Error) || error.cause === undefined) throw error
        throw new Error(describeError(error), { cause: error })
      }
    })()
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
