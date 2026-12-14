/**
 * OpenAI 兼容协议的适配器基类（供 provider 包复用）。
 *
 * DeepSeek、火山方舟（豆包）等服务都实现了 `/chat/completions` 的 SSE 流式协议，
 * 差异只有 base URL、凭据变量名与默认模型。把协议实现放在这里，provider 包只剩
 * 一段声明，避免同一套 SSE 逻辑被复制多份后各自漂移。
 *
 * 本包只提供实现，不注册服务；注册仍由各 provider 包调用 `ctx.llm.registerAdapter`。
 *
 * @module @coridis/llm-openai-compatible
 */

import type { LlmAdapter, LlmMessage, LlmRequest, LlmStreamChunk, LlmToolCall } from '@coridis/llm'

export interface OpenAiCompatibleOptions {
  /** provider 名，同时用于错误前缀与注册键。 */
  provider: string
  /** 读取 API key 的环境变量名。 */
  apiKeyEnv: string
  /** 读取 base URL 的环境变量名。 */
  baseUrlEnv?: string
  /** 未配置环境变量时使用的地址，不含结尾斜杠。 */
  defaultBaseUrl: string
  /** 未指定模型时使用的 id。 */
  defaultModel: string
  /** 单次请求的输出上限。 */
  maxTokens?: number
}

type WirePart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

interface WireMessage {
  role: string
  content: string | WirePart[] | null
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  tool_call_id?: string
}

/** 把内部消息投影为各家通用线上格式。 */
export function toWireMessage(message: LlmMessage): WireMessage {
  const base: WireMessage = { role: message.role, content: message.content as string | null }
  if (typeof message.content !== 'string') {
    // OpenAI 兼容协议用 `image_url` 承载图片，base64 走 data URL
    base.content = message.content.flatMap((part): WirePart[] => {
      if (part.type === 'text') return part.text ? [{ type: 'text', text: part.text }] : []
      if (part.type === 'image')
        return [{ type: 'image_url', image_url: { url: `data:${part.mediaType};base64,${part.data}` } }]
      return []
    })
  }
  if (message.toolCalls?.length) {
    base.tool_calls = message.toolCalls.map((call) => ({
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
    }))
    if (!base.content) base.content = null
  }
  if (message.toolCallId) base.tool_call_id = message.toolCallId
  return base
}

/** 按 OpenAI 兼容协议发起一次流式请求。 */
export class OpenAiCompatibleAdapter implements LlmAdapter {
  readonly provider: string

  private readonly options: OpenAiCompatibleOptions

  constructor(options: OpenAiCompatibleOptions) {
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

  available(): boolean {
    return Boolean(this.apiKey)
  }

  async *stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmStreamChunk> {
    const apiKey = this.apiKey
    if (!apiKey) {
      yield { type: 'finish', reason: 'error' }
      throw new Error(`coridis/${this.provider}: 未配置 ${this.options.apiKeyEnv}`)
    }

    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: request.model || this.options.defaultModel,
        messages: request.messages.map(toWireMessage),
        tools: request.tools?.length ? request.tools : undefined,
        max_tokens: request.maxTokens ?? this.options.maxTokens,
        stream: true,
        stream_options: { include_usage: true },
      }),
    })

    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => '')
      throw new Error(`coridis/${this.provider}: HTTP ${response.status} ${detail.slice(0, 200)}`)
    }

    // 有些网关不返回 SSE，而是直接给一份完整 JSON（评测平台的转发层就是这样）。
    // 只认 `data:` 行会把这种响应解析成空内容，因此按 content-type 分流。
    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.includes('text/event-stream')) {
      const payload = (await response.json()) as {
        choices?: {
          message?: {
            content?: string | null
            tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[]
          }
          finish_reason?: string
        }[]
        usage?: { prompt_tokens?: number; completion_tokens?: number }
      }
      const choice = payload.choices?.[0]
      const message = choice?.message ?? {}
      const toolCalls = message.tool_calls ?? []

      if (typeof message.content === 'string' && message.content.length > 0) {
        yield { type: 'text-delta', text: message.content }
      }

      for (const [index, call] of toolCalls.entries()) {
        let args: unknown = {}
        try {
          args = call.function?.arguments ? JSON.parse(call.function.arguments) : {}
        } catch {
          args = { raw: call.function?.arguments }
        }
        yield {
          type: 'tool-call',
          call: { id: call.id || `call_${index}`, name: call.function?.name ?? '', arguments: args },
        }
      }

      if (payload.usage) {
        yield {
          type: 'usage',
          inputTokens: Number(payload.usage.prompt_tokens ?? 0),
          outputTokens: Number(payload.usage.completion_tokens ?? 0),
        }
      }

      const reason =
        toolCalls.length > 0 ? 'tool-calls' : choice?.finish_reason === 'length' ? 'length' : 'stop'
      yield { type: 'finish', reason }
      return
    }

    // tool_calls 的 id / name / arguments 是分片到达的，按 index 累积后一次性发出
    const calls = new Map<number, { id: string; name: string; args: string }>()
    const decoder = new TextDecoder()
    let buffer = ''
    const finish = { reason: 'stop' as 'stop' | 'tool-calls' | 'length' | 'error' }

    // 一行的处理抽出来复用：流结束时 buffer 里可能还压着最后一行，
    // 不补处理一次就会丢掉末尾那条正文。
    const handle = function* (raw: string): Generator<LlmStreamChunk> {
      const line = raw.trim()
      if (!line.startsWith('data:')) return
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') return
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(payload)
      } catch {
        return
      }
      const choices = parsed['choices'] as
        | { delta?: Record<string, unknown>; finish_reason?: string }[]
        | undefined
      const choice = choices?.[0]
      const delta = (choice?.delta ?? {}) as Record<string, unknown>

      if (typeof delta['content'] === 'string' && delta['content'].length > 0) {
        yield { type: 'text-delta', text: delta['content'] }
      }

      const fragments = delta['tool_calls'] as
        | { index?: number; id?: string; function?: { name?: string; arguments?: string } }[]
        | undefined
      for (const fragment of fragments ?? []) {
        const index = Number(fragment.index ?? 0)
        const slot = calls.get(index) ?? { id: '', name: '', args: '' }
        if (fragment.id) slot.id = fragment.id
        if (fragment.function?.name) slot.name = fragment.function.name
        if (fragment.function?.arguments) slot.args += fragment.function.arguments
        calls.set(index, slot)
      }

      if (choice?.finish_reason === 'tool_calls') finish.reason = 'tool-calls'
      else if (choice?.finish_reason === 'length') finish.reason = 'length'

      const usage = parsed['usage'] as { prompt_tokens?: number; completion_tokens?: number } | undefined
      if (usage) {
        yield {
          type: 'usage',
          inputTokens: Number(usage.prompt_tokens ?? 0),
          outputTokens: Number(usage.completion_tokens ?? 0),
        }
      }
    }

    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const raw of lines) yield* handle(raw)
    }
    // 收尾：解码器可能还压着半个多字节字符，buffer 里也可能留着没有换行结尾的末行
    for (const raw of (buffer + decoder.decode()).split('\n')) yield* handle(raw)

    for (const [index, slot] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
      let args: unknown = {}
      try {
        args = slot.args ? JSON.parse(slot.args) : {}
      } catch {
        args = { raw: slot.args }
      }
      const call: LlmToolCall = { id: slot.id || `call_${index}`, name: slot.name, arguments: args }
      yield { type: 'tool-call', call }
    }

    yield {
      type: 'finish',
      reason: finish.reason === 'length' || calls.size === 0 ? finish.reason : 'tool-calls',
    }
  }
}
