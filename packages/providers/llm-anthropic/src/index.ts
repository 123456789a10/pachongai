/**
 * Anthropic Messages API 适配器，注册到 `ctx.llm`。
 *
 * 与 OpenAI 兼容协议不同，Anthropic 把系统提示放在顶层 `system`，工具调用与
 * 工具结果使用内容块而不是独立消息字段。这里负责把 coridis 的中立消息投影成
 * `POST /v1/messages` 的请求体，并把 SSE 的文本、`tool_use` 与用量转回流式词汇。
 *
 * 凭据只从环境变量读取；base URL 可以指向官方地址，也可以指向兼容中转。
 *
 * @module @coridis/llm-anthropic
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { LlmAdapter, LlmMessage, LlmRequest, LlmStreamChunk } from '@coridis/llm'

export const name = 'llm-anthropic'

export const inject = ['llm']

export interface Config {
  /** 读取 API key 的环境变量名。 */
  apiKeyEnv?: string
  /** 读取 base URL 的环境变量名。 */
  baseUrlEnv?: string
  /** 默认模型 id。 */
  defaultModel?: string
  /** 单次请求的输出上限；Anthropic 要求必填。 */
  maxTokens?: number
  /** `anthropic-version` 请求头。 */
  version?: string
}

export const Config: z<Config> = z.object({
  apiKeyEnv: z.string().default('ANTHROPIC_API_KEY'),
  baseUrlEnv: z.string().default('ANTHROPIC_BASE_URL'),
  defaultModel: z.string().default('claude-sonnet-5-5'),
  maxTokens: z.number().step(1).min(1).default(8192),
  version: z.string().default('2023-06-01'),
})

export interface AnthropicAdapterOptions {
  /** provider 名，同时用于错误前缀与注册键。 */
  readonly provider: string
  /** 读取 API key 的环境变量名。 */
  readonly apiKeyEnv: string
  /** 读取 base URL 的环境变量名。 */
  readonly baseUrlEnv?: string
  /** 未配置环境变量时使用的地址，不含结尾斜杠。 */
  readonly defaultBaseUrl: string
  /** 未指定模型时使用的 id。 */
  readonly defaultModel: string
  /** 单次请求的输出上限。 */
  readonly maxTokens?: number
  /** `anthropic-version` 请求头。 */
  readonly version?: string
}

type AnthropicBlock =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'image'
      readonly source: { readonly type: 'base64'; readonly media_type: string; readonly data: string }
    }
  | { readonly type: 'tool_use'; readonly id: string; readonly name: string; readonly input: unknown }
  | { readonly type: 'tool_result'; readonly tool_use_id: string; readonly content: string }

interface AnthropicMessage {
  role: 'user' | 'assistant'
  content: AnthropicBlock[]
}

interface AnthropicStreamEvent {
  readonly type?: string
  readonly index?: number
  readonly message?: unknown
  readonly content_block?: unknown
  readonly delta?: unknown
  readonly usage?: unknown
  readonly error?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** 把系统提示拆到顶层，并把工具消息折叠成 `tool_result` 内容块。 */
export function toAnthropicMessages(messages: readonly LlmMessage[]): {
  system: string | undefined
  messages: AnthropicMessage[]
} {
  const system: string[] = []
  const out: AnthropicMessage[] = []

  const push = (role: 'user' | 'assistant', blocks: AnthropicBlock[], leading = false): void => {
    if (blocks.length === 0) return
    const last = out.at(-1)
    if (last?.role === role) {
      if (leading) last.content.unshift(...blocks)
      else last.content.push(...blocks)
      return
    }
    out.push({ role, content: blocks })
  }

  /** 用户消息可能是纯文本，也可能是图文混排的块数组。 */
  const userBlocks = (content: LlmMessage['content']): AnthropicBlock[] => {
    if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
    return content.flatMap((part): AnthropicBlock[] => {
      if (part.type === 'text') return part.text ? [{ type: 'text', text: part.text }] : []
      if (part.type === 'image')
        return [
          {
            type: 'image',
            source: { type: 'base64', media_type: part.mediaType, data: part.data },
          },
        ]
      return []
    })
  }

  for (const message of messages) {
    switch (message.role) {
      case 'system':
        if (typeof message.content === 'string' && message.content) system.push(message.content)
        break
      case 'user':
        push('user', userBlocks(message.content))
        break
      case 'assistant': {
        const blocks: AnthropicBlock[] = []
        const text = typeof message.content === 'string' ? message.content : ''
        if (text) blocks.push({ type: 'text', text })
        for (const call of message.toolCalls ?? []) {
          blocks.push({
            type: 'tool_use',
            id: call.id,
            name: call.name,
            input: isRecord(call.arguments) ? call.arguments : {},
          })
        }
        push('assistant', blocks)
        break
      }
      case 'tool':
        if (!message.toolCallId) break
        push(
          'user',
          [{
            type: 'tool_result',
            tool_use_id: message.toolCallId,
            content: typeof message.content === 'string' ? message.content : '',
          }],
          true,
        )
        break
    }
  }

  return {
    system: system.length > 0 ? system.join('\n\n') : undefined,
    messages: out,
  }
}

/** 把 agent-loop 投影的 OpenAI 函数声明转成 Anthropic 的 `input_schema`。 */
export function toAnthropicTool(tool: unknown): Record<string, unknown> | undefined {
  if (!isRecord(tool)) return undefined
  const source = isRecord(tool['function']) ? tool['function'] : tool
  const name = source['name']
  if (typeof name !== 'string' || !name) return undefined
  const schema = source['parameters'] ?? source['input_schema']
  return {
    name,
    description: typeof source['description'] === 'string' ? source['description'] : undefined,
    input_schema: isRecord(schema) ? schema : { type: 'object', properties: {} },
  }
}

function stopReason(reason: string): 'stop' | 'length' {
  return reason === 'max_tokens' ? 'length' : 'stop'
}

/** 按 Anthropic Messages API 发起一次流式请求。 */
export class AnthropicAdapter implements LlmAdapter {
  readonly provider: string

  private readonly options: AnthropicAdapterOptions

  constructor(options: AnthropicAdapterOptions) {
    this.options = options
    this.provider = options.provider
  }

  private get apiKey(): string | undefined {
    const key = process.env[this.options.apiKeyEnv]
    return key?.trim() || undefined
  }

  private get baseUrl(): string {
    const envName = this.options.baseUrlEnv
    const fromEnv = envName ? process.env[envName]?.trim() : undefined
    return (fromEnv || this.options.defaultBaseUrl).replace(/\/+$/, '')
  }

  /** 允许 base URL 直接写到 `/v1`，两种写法都落到 `/v1/messages`。 */
  private get endpoint(): string {
    const base = this.baseUrl
    return base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`
  }

  available(): boolean {
    return Boolean(this.apiKey)
  }

  async *stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmStreamChunk> {
    const apiKey = this.apiKey
    if (!apiKey) {
      yield { type: 'finish', reason: 'error' }
      throw new Error(`coridis/${this.provider}: 未配置 ${this.options.apiKeyEnv}`)
    }

    const { system, messages } = toAnthropicMessages(request.messages)
    const tools = (request.tools ?? [])
      .map(toAnthropicTool)
      .filter((tool): tool is Record<string, unknown> => tool !== undefined)

    const response = await fetch(this.endpoint, {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': this.options.version ?? '2023-06-01',
      },
      body: JSON.stringify({
        model: request.model || this.options.defaultModel,
        max_tokens: request.maxTokens ?? this.options.maxTokens ?? 8192,
        system,
        messages,
        tools: tools.length > 0 ? tools : undefined,
        stream: true,
      }),
    })

    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => '')
      throw new Error(`coridis/${this.provider}: HTTP ${response.status} ${detail.slice(0, 200)}`)
    }

    const blocks = new Map<number, { id: string; name: string; json: string; input: unknown }>()
    const closed = new Set<number>()
    let inputTokens = 0
    let outputTokens = 0
    let reason = 'end_turn'
    let calls = 0
    // 流在收到 message_delta 之前就被取消或断连时，已经知道的用量（至少是
    // message_start 里的 input_tokens）仍要在 throw 前交出，否则整步用量全丢。
    let usageSent = false

    const emitTool = (index: number): LlmStreamChunk | undefined => {
      const block = blocks.get(index)
      if (!block || closed.has(index)) return undefined
      closed.add(index)
      let args: unknown = block.input ?? {}
      if (block.json) {
        try {
          args = JSON.parse(block.json)
        } catch {
          args = { raw: block.json }
        }
      }
      calls += 1
      return {
        type: 'tool-call',
        call: { id: block.id || `call_${index}`, name: block.name, arguments: args },
      }
    }

    const decoder = new TextDecoder()
    let buffer = ''
    const provider = this.provider
    // 中途被取消（超时中止）时先交出已知用量，再把取消原样抛出：
    // 适配器契约不允许自己吞掉取消，但已拿到的用量不该跟着丢掉。
    const flushUsage = function* (): Generator<LlmStreamChunk> {
      if (usageSent || (inputTokens <= 0 && outputTokens <= 0)) return
      usageSent = true
      yield { type: 'usage', inputTokens, outputTokens }
    }

    const handle = function* (raw: string): Generator<LlmStreamChunk> {
      const line = raw.trim()
      if (!line.startsWith('data:')) return
      const payload = line.slice(5).trim()
      if (!payload || payload === '[DONE]') return

      let event: AnthropicStreamEvent
      try {
        event = JSON.parse(payload) as AnthropicStreamEvent
      } catch {
        return
      }

      switch (event.type) {
        case 'error': {
          const error = event.error
          const detail =
            isRecord(error) && typeof error['message'] === 'string'
              ? error['message']
              : '上游返回错误'
          throw new Error(`coridis/${provider}: ${detail}`)
        }
        case 'message_start': {
          const message = event.message
          const usage = isRecord(message) ? message['usage'] : undefined
          if (isRecord(usage)) inputTokens = Number(usage['input_tokens'] ?? 0)
          break
        }
        case 'content_block_start': {
          const index = Number(event.index ?? 0)
          const block = event.content_block
          if (!isRecord(block)) break
          if (block['type'] === 'tool_use') {
            blocks.set(index, {
              id: typeof block['id'] === 'string' ? block['id'] : '',
              name: typeof block['name'] === 'string' ? block['name'] : '',
              json: '',
              input: block['input'],
            })
          } else if (
            block['type'] === 'text' &&
            typeof block['text'] === 'string' &&
            block['text'].length > 0
          ) {
            yield { type: 'text-delta', text: block['text'] }
          }
          break
        }
        case 'content_block_delta': {
          const index = Number(event.index ?? 0)
          const delta = event.delta
          if (!isRecord(delta)) break
          if (delta['type'] === 'text_delta' && typeof delta['text'] === 'string') {
            if (delta['text'].length > 0) yield { type: 'text-delta', text: delta['text'] }
          } else if (
            delta['type'] === 'input_json_delta' &&
            typeof delta['partial_json'] === 'string'
          ) {
            const block = blocks.get(index)
            if (block) block.json += delta['partial_json']
          }
          break
        }
        case 'content_block_stop': {
          const chunk = emitTool(Number(event.index ?? 0))
          if (chunk) yield chunk
          break
        }
        case 'message_delta': {
          const delta = event.delta
          if (isRecord(delta) && typeof delta['stop_reason'] === 'string') {
            reason = delta['stop_reason']
          }
          if (isRecord(event.usage)) {
            outputTokens = Number(event.usage['output_tokens'] ?? 0)
          }
          break
        }
      }
    }

    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''

        for (const raw of lines) yield* handle(raw)
      }
      // 收尾：解码器可能还压着半个多字节字符，buffer 里也可能留着没有换行结尾的末行
      for (const raw of (buffer + decoder.decode()).split('\n')) yield* handle(raw)
    } catch (error) {
      yield* flushUsage()
      throw error
    }

    for (const index of blocks.keys()) {
      const chunk = emitTool(index)
      if (chunk) yield chunk
    }
    yield* flushUsage()
    yield { type: 'finish', reason: calls > 0 ? 'tool-calls' : stopReason(reason) }
  }
}

export function apply(ctx: Context, config: Config): void {
  const adapter = new AnthropicAdapter({
    provider: 'anthropic',
    apiKeyEnv: config.apiKeyEnv ?? 'ANTHROPIC_API_KEY',
    baseUrlEnv: config.baseUrlEnv ?? 'ANTHROPIC_BASE_URL',
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: config.defaultModel ?? 'claude-sonnet-5-5',
    maxTokens: config.maxTokens ?? 8192,
    version: config.version ?? '2023-06-01',
  })
  ctx.effect(() => ctx.llm.registerAdapter(adapter), 'llm-anthropic:register')
}
