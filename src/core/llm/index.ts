/**
 * Minimal LLM core: adapter seam, streaming call, and the `llm/stream`
 * waterfall. Provider transports live in their own plugin.
 *
 * @module @deepseek-ai/dsh-llm
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { GenerateOptions, StreamChunk } from './types.ts'

export * from './types.ts'

/** Provider adapter contract. Implementations must honor `signal`. */
export interface LlmAdapter {
  readonly provider: string
  stream(options: GenerateOptions, signal: AbortSignal): AsyncIterable<StreamChunk>
}

export interface Config {
  /** Provider used when the caller does not name one. */
  defaultProvider?: string
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    llm: LlmRuntime
  }

  interface Events {
    /** Wrap one streaming call; call `next()` to delegate. @mode waterfall */
    'llm/stream'(
      options: GenerateOptions,
      signal: AbortSignal,
      next: () => AsyncIterable<StreamChunk>,
    ): AsyncIterable<StreamChunk>
  }
}

/** Adapter registry and streaming entry point. */
export default class LlmRuntime extends Service {
  private readonly adapters = new Map<string, LlmAdapter>()
  readonly defaultProvider: string

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'llm')
    this.defaultProvider = config.defaultProvider ?? 'deepseek'
  }

  /** Register one provider adapter; returns its disposer. */
  registerAdapter(adapter: LlmAdapter): () => void {
    if (this.adapters.has(adapter.provider)) {
      throw new Error(`coridis/llm: provider ${adapter.provider} is already registered`)
    }
    this.adapters.set(adapter.provider, adapter)
    return () => {
      this.adapters.delete(adapter.provider)
    }
  }

  /** Stream one call through the `llm/stream` waterfall. */
  stream(options: GenerateOptions, signal: AbortSignal): AsyncIterable<StreamChunk> {
    const provider = options.provider || this.defaultProvider
    const adapter = this.adapters.get(provider)
    if (!adapter) throw new Error(`coridis/llm: no provider ${provider}`)
    const resolved = { ...options, provider }
    return this.ctx.waterfall('llm/stream', resolved, signal, () => adapter.stream(resolved, signal))
  }

  /** Registered provider ids. */
  listAdapters(): readonly string[] {
    return [...this.adapters.keys()]
  }
}
