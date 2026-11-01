/**
 * DeepSeek 模型适配器，注册到 `ctx.llm`。
 *
 * 凭据只从环境变量读取，不写入组合文件；缺少凭据时适配器仍然注册，
 * 但 `available()` 为 false，调用时返回结构化错误而不是静默跳过。
 *
 * @module @coridis/llm-deepseek
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { LlmAdapter, LlmMessage, LlmRequest, LlmStreamChunk, LlmToolCall } from '@coridis/llm'

export const name = 'llm-deepseek'

export const inject = ['llm']

export interface Config {
  /** 读取 API key 的环境变量名。 */
  apiKeyEnv?: string
  /** 读取 base URL 的环境变量名。 */
  baseUrlEnv?: string
  /** 默认模型 id。 */
  defaultModel?: string
  /** 单次请求的输出上限。 */
  maxTokens?: number
}

export const Config: z<Config> = z.object({
  apiKeyEnv: z.string().default('DEEPSEEK_API_KEY'),
  baseUrlEnv: z.string().default('DEEPSEEK_BASE_URL'),
  defaultModel: z.string().default('deepseek-chat'),
  maxTokens: z.number().step(1).min(1).default(8192),
})

interface WireMessage {
  role: string
  content: string | null
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  tool_call_id?: string
}

function toWire(message: LlmMessage): WireMessage {
  const base: WireMessage = { role: message.role, content: message.content }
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

/** DeepSeek 的 `LlmAdapter` 实现。 */
export class DeepSeekAdapter implements LlmAdapter {
  readonly provider = 'deepseek'

  constructor(private readonly config: Config) {}

  private get apiKey(): string | undefined {
    const key = process.env[this.config.apiKeyEnv ?? 'DEEPSEEK_API_KEY']
    return key?.trim() || undefined
  }

  private get baseUrl(): string {
    const url = process.env[this.config.baseUrlEnv ?? 'DEEPSEEK_BASE_URL']
    return (url?.trim() || 'https://api.deepseek.com').replace(/\/+$/, '')
  }

  available(): boolean {
    return Boolean(this.apiKey)
  }

  async *stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmStreamChunk> {
    const apiKey = this.apiKey
    if (!apiKey) {
      yield { type: 'finish', reason: 'error' }
      throw new Error('coridis/llm-deepseek: 未配置 DEEPSEEK_API_KEY')
    }

    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: request.model || this.config.defaultModel,
        messages: request.messages.map(toWire),
        tools: request.tools?.length ? request.tools : undefined,
        max_tokens: request.maxTokens ?? this.config.maxTokens,
        stream: true,
        stream_options: { include_usage: true },
      }),
    })

    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => '')
      throw new Error(`coridis/llm-deepseek: HTTP ${response.status} ${detail.slice(0, 200)}`)
    }

    const calls = new Map<number, { id: string; name: string; args: string }>()
    const decoder = new TextDecoder()
    let buffer = ''
    let reason: 'stop' | 'tool-calls' | 'length' | 'error' = 'stop'

    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const raw of lines) {
        const line = raw.trim()
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (payload === '[DONE]') continue
        let parsed: any
        try {
          parsed = JSON.parse(payload)
        } catch {
          continue
        }
        const choice = parsed.choices?.[0]
        const delta = choice?.delta ?? {}
        if (typeof delta.content === 'string' && delta.content.length > 0) {
          yield { type: 'text-delta', text: delta.content }
        }
        for (const call of delta.tool_calls ?? []) {
          const index = Number(call.index ?? 0)
          const slot = calls.get(index) ?? { id: '', name: '', args: '' }
          if (call.id) slot.id = call.id
          if (call.function?.name) slot.name = call.function.name
          if (call.function?.arguments) slot.args += call.function.arguments
          calls.set(index, slot)
        }
        if (choice?.finish_reason === 'tool_calls') reason = 'tool-calls'
        else if (choice?.finish_reason === 'length') reason = 'length'
        if (parsed.usage) {
          yield {
            type: 'usage',
            inputTokens: Number(parsed.usage.prompt_tokens ?? 0),
            outputTokens: Number(parsed.usage.completion_tokens ?? 0),
          }
        }
      }
    }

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

    yield { type: 'finish', reason: calls.size > 0 ? 'tool-calls' : reason }
  }
}

/** 注册 DeepSeek 适配器。 */
export function apply(ctx: Context, config: Config): void {
  const adapter = new DeepSeekAdapter(config)
  ctx.effect(() => ctx.llm.registerAdapter(adapter), 'llm-deepseek:register')
}
