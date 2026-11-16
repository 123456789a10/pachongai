/**
 * Tool Service Definition：模型可见工具注册表与受控执行管线（`ctx.tools`）。
 *
 * 注册一个工具就足以让它可见：注册表把 schema 汇入系统提示词，并按当前作用域选择
 * 执行器。`tools/pre-execute`、`tools/execute`、`tools/post-execute` 是流水线扩展点。
 *
 * @module @coridis/tools
 */

import { Service, type Context } from '@deepseek-ai/cordis'

declare module '@deepseek-ai/cordis' {
  interface Context {
    tools: ToolRegistry
  }

  interface Events {
    /** 工具集发生变化。@mode emit */
    'tools/change'(): void
    /** 调用前拦截；抛错即视为该次调用失败。@mode parallel */
    'tools/pre-execute'(call: ToolCall): void | Promise<void>
    /** 环绕执行体；监听器必须调用 `next()`。@mode waterfall */
    'tools/execute'(call: ToolCall, next: () => Promise<ToolResult>): Promise<ToolResult>
    /** 结果已归一后的观察点。@mode parallel */
    'tools/post-execute'(call: ToolCall, result: ToolResult): void | Promise<void>
    /** 单次调用开始。@mode emit */
    'tools/start'(call: ToolCall): void
    /** 单次调用结束，携带耗时与是否失败。@mode emit */
    'tools/end'(call: ToolCall, result: ToolResult, durationMs: number): void
    /** 长任务的进度播报，供界面显示分页/行数。@mode emit */
    'task/progress'(progress: { done: number; total: number; rows?: number; label?: string }): void
  }
}

/** 工具执行期间可访问的调用上下文。工具必须观察 `signal` 的取消。 */
export interface ToolExecutionContext {
  readonly signal: AbortSignal
}

/** 工具定义：模型面对的名称、描述、参数 schema，以及唯一的执行体。 */
export interface ToolDefinition<Args = unknown, Value = unknown> {
  readonly name: string
  readonly description: string
  /** 参数声明的统一 schema DSL 或 JSON Schema 节点。 */
  readonly parameters: Record<string, unknown>
  /** 声明式超时预算；由超时策略插件强制执行。 */
  readonly timeoutMs?: number
  execute(args: Args, exec: ToolExecutionContext): Promise<Value>
}

/** 投影到模型请求中的工具声明。 */
export interface ToolSchema {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
}

/** 模型发起的一次工具调用。 */
export interface ToolCall {
  readonly id: string
  readonly name: string
  readonly arguments: unknown
}

/** 归一化后的工具结果。普通工具失败不结束当前 turn。 */
export interface ToolResult {
  readonly callId: string
  readonly content: string
  readonly isError?: boolean
}

/** 把一个工具定义收窄为 `ToolDefinition`。不做运行时校验。 */
export function defineTool<Args, Value>(
  definition: ToolDefinition<Args, Value>,
): ToolDefinition<Args, Value> {
  return definition
}

interface Entry {
  readonly definition: ToolDefinition
}

interface Mask {
  readonly allow?: readonly string[]
  readonly deny?: readonly string[]
}

function stringify(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** 工具注册表服务。 */
export default class ToolRegistry extends Service {
  private entries: Entry[] = []
  private masks: Mask[] = []

  constructor(ctx: Context) {
    super(ctx, 'tools')
  }

  /** 注册一个工具。返回 fiber 持有的 disposer。 */
  register(definition: ToolDefinition): () => void {
    const entry: Entry = { definition }
    this.entries.push(entry)
    this.ctx.emit('tools/change')
    return () => {
      const index = this.entries.indexOf(entry)
      if (index >= 0) this.entries.splice(index, 1)
      this.ctx.emit('tools/change')
    }
  }

  /** 解析当前作用域下可见的工具定义。 */
  get(name: string): ToolDefinition | undefined {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i]!
      if (entry.definition.name === name && this.allowed(name)) return entry.definition
    }
    return undefined
  }

  /** 当前作用域可见的工具 schema，供提示词组装使用。 */
  schemas(): readonly ToolSchema[] {
    const seen = new Set<string>()
    const out: ToolSchema[] = []
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const { name, description, parameters } = this.entries[i]!.definition
      if (seen.has(name) || !this.allowed(name)) continue
      seen.add(name)
      out.unshift({ name, description, parameters })
    }
    return out
  }

  /** 执行一整批原始调用，按并发上限调度并保持结果顺序。 */
  async execute(
    batch: readonly ToolCall[],
    options?: { signal?: AbortSignal; maxConcurrency?: number },
  ): Promise<readonly ToolResult[]> {
    const signal = options?.signal ?? new AbortController().signal
    const limit = Math.max(1, options?.maxConcurrency ?? 4)
    const results: ToolResult[] = new Array(batch.length)
    let cursor = 0

    const worker = async (): Promise<void> => {
      while (cursor < batch.length) {
        const index = cursor++
        const call = batch[index]!
        results[index] = await this.runOne(call, signal)
      }
    }

    await Promise.all(Array.from({ length: Math.min(limit, batch.length) }, worker))
    return results
  }

  /** 给当前 Agent 的全局工具集叠加 allow/deny 掩码。掩码取交集，dispose 后解除。 */
  restrict(filter: { allow?: readonly string[]; deny?: readonly string[] }): () => void {
    const mask: Mask = filter
    this.masks.push(mask)
    this.ctx.emit('tools/change')
    return () => {
      const index = this.masks.indexOf(mask)
      if (index >= 0) this.masks.splice(index, 1)
      this.ctx.emit('tools/change')
    }
  }

  private allowed(name: string): boolean {
    for (const mask of this.masks) {
      if (mask.allow && !mask.allow.includes(name)) return false
      if (mask.deny?.includes(name)) return false
    }
    return true
  }

  private async runOne(call: ToolCall, signal: AbortSignal): Promise<ToolResult> {
    const startedAt = Date.now()
    this.ctx.emit('tools/start', call)

    const fallback = async (): Promise<ToolResult> => {
      const definition = this.get(call.name)
      if (!definition) {
        return { callId: call.id, content: `未知工具：${call.name}`, isError: true }
      }
      try {
        const value = await definition.execute(call.arguments, { signal })
        return { callId: call.id, content: stringify(value) }
      } catch (error) {
        return { callId: call.id, content: (error as Error).message, isError: true }
      }
    }

    try {
      await this.ctx.parallel('tools/pre-execute', call)
      const result = await this.ctx.waterfall('tools/execute', call, fallback)
      await this.ctx.parallel('tools/post-execute', call, result)
      this.ctx.emit('tools/end', call, result, Date.now() - startedAt)
      return result
    } catch (error) {
      const failed: ToolResult = { callId: call.id, content: (error as Error).message, isError: true }
      this.ctx.emit('tools/end', call, failed, Date.now() - startedAt)
      throw error
    }
  }
}
