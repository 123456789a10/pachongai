/**
 * Provider-neutral messages, tool declarations, and streaming chunks.
 *
 * The upstream copy also models images, files, reasoning blocks, model
 * discovery, pricing, and replay records; the crawler core only needs text,
 * tool calls, usage, and a finish reason.
 *
 * @module @deepseek-ai/dsh-llm
 */

export type LlmRole = 'system' | 'user' | 'assistant' | 'tool'

/** A tool call issued by the model. */
export interface LlmToolCall {
  readonly id: string
  readonly name: string
  readonly arguments: unknown
}

export interface LlmMessage {
  readonly role: LlmRole
  readonly content: string
  /** Tool calls carried by an assistant message. */
  readonly toolCalls?: readonly LlmToolCall[]
  /** Call id answered by a tool message. */
  readonly toolCallId?: string
}

/** Model-visible declaration of one callable tool. */
export interface ToolSchema {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
}

export type FinishReason = 'stop' | 'tool-calls' | 'length' | 'error'

/** Streaming frame. `finish` is always the last chunk of one stream. */
export type StreamChunk =
  | { readonly type: 'text-delta'; readonly text: string }
  | { readonly type: 'tool-call'; readonly call: LlmToolCall }
  | { readonly type: 'usage'; readonly inputTokens: number; readonly outputTokens: number }
  | { readonly type: 'finish'; readonly reason: FinishReason }

/** One fully assembled model request. */
export interface GenerateOptions {
  readonly provider: string
  readonly model: string
  readonly messages: readonly LlmMessage[]
  readonly tools?: readonly ToolSchema[]
  readonly maxTokens?: number
}
