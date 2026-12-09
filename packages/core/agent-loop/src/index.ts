/**
 * 默认 agent 驱动（`ctx.agentLoop`）。
 *
 * 一个 turn 由零或多个 step 组成；一个 step = 一次模型请求 + 它发起的工具调用。
 *
 * ```text
 * turn/start
 *   认领输入 → 组装提示词 + 本步工具 schema
 *   step/start → llm/stream → assistant/message
 *   tool/call* → tools/pre-execute → tools/execute → tools/post-execute → tool/result*
 *   step/end → 还有待执行的工具或新输入？下一 step : 关闭 turn
 * turn/end
 * ```
 *
 * 所有 turn/step 事件都是持久 session 事件；请求中途的流式帧只存在于进程内。
 *
 * @module @coridis/agent-loop
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { randomUUID } from 'node:crypto'
import type { Agent, AgentCreateRequest, AgentStatus } from '@coridis/agent'
import type { LlmMessage, LlmToolCall } from '@coridis/llm'
import type { ToolCall, ToolSchema } from '@coridis/tools'
import type {} from '@coridis/system-prompt'

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentLoop: AgentLoop
  }
}

export interface Config {
  /** 同一 step 内并发执行工具的上限。 */
  maxParallelToolCalls?: number
  /** 未显式选择时使用的模型。 */
  defaultModel?: string
  /** 单个 turn 内允许的最大 step 数；超出视为模型失控。 */
  maxSteps?: number
}

export const Config: z<Config> = z.object({
  maxParallelToolCalls: z.number().step(1).min(1).default(4),
  defaultModel: z.string().default('deepseek-chat'),
  maxSteps: z.number().step(1).min(1).default(16),
})

/** 把 `ToolSchema` 投影为 OpenAI 风格的函数声明。 */
function toFunctionSchema(schema: ToolSchema): Record<string, unknown> {
  return {
    type: 'function',
    function: { name: schema.name, description: schema.description, parameters: schema.parameters },
  }
}

class LoopAgent implements Agent {
  readonly id = randomUUID()
  private readonly inputs: (string | readonly unknown[])[] = []
  private controller: AbortController | undefined
  private current: AgentStatus = 'idle'
  private running: Promise<void> | undefined

  constructor(
    private readonly loop: AgentLoop,
    readonly session: import('@coridis/session').Session,
    public provider: string,
    public model: string,
  ) {}

  get status(): AgentStatus {
    return this.current
  }

  set status(value: AgentStatus) {
    if (this.current === value) return
    this.current = value
    this.loop.notifyStatus(this, value)
  }

  async send(text: string | readonly unknown[]): Promise<void> {
    this.inputs.push(text)
    const previous = this.running ?? Promise.resolve()
    this.running = previous.then(() => this.loop.run(this))
    await this.running
  }

  cancel(): void {
    this.controller?.abort()
  }

  /** 切换后续请求使用的 provider 与模型。 */
  setModel(provider: string, model: string): void {
    this.provider = provider
    this.model = model
  }

  nextInput(): string | readonly unknown[] | undefined {
    return this.inputs.shift()
  }

  beginTurn(): AbortSignal {
    this.controller = new AbortController()
    return this.controller.signal
  }

  endTurn(): void {
    this.controller = undefined
  }
}

/** 具体驱动与 Agent 工厂。 */
export default class AgentLoop extends Service {
  static inject = ['agents', 'sessions', 'llm', 'tools', 'systemPrompt']
  static Config = Config

  private readonly maxParallel: number
  private readonly defaultModel: string
  private readonly maxSteps: number

  constructor(ctx: Context, config: Config) {
    super(ctx, 'agentLoop')
    this.maxParallel = config.maxParallelToolCalls ?? 4
    this.defaultModel = config.defaultModel ?? 'deepseek-chat'
    this.maxSteps = config.maxSteps ?? 16
    ctx.effect(
      () => ctx.agents.setFactory((request) => this.createAgent(request)),
      'agent-loop:factory',
    )
  }

  /** 状态变更广播给 `agent/status` 监听者。 */
  notifyStatus(agent: Agent, status: AgentStatus): void {
    this.ctx.emit('agent/status', agent, status)
  }

  /** 为会话创建 Agent 并提交首条输入。 */
  async submit(sessionId: string, text: string | readonly unknown[]): Promise<void> {
    const existing = this.ctx.agents.findBySession(sessionId)
    const agent = existing ?? (await this.ctx.agents.create({
      sessionId,
      provider: this.ctx.llm.defaultProvider,
      model: this.defaultModel,
    }))
    await agent.send(text)
  }

  /** 运行一个 turn 直到没有待办工作。 */
  async run(agent: Agent): Promise<void> {
    const loop = agent as LoopAgent
    loop.status = 'running'
    const signal = loop.beginTurn()
    try {
      for (;;) {
        const input = loop.nextInput()
        if (input === undefined) break
        loop.session.append({ type: 'turn/start', at: Date.now(), data: {} })
        // 图文混排的输入同时记下纯文本与内容块：`text` 供日志与界面显示，
        // `parts` 供 `messages()` 原样重建模型输入
        loop.session.append(
          typeof input === 'string'
            ? { type: 'user/message', at: Date.now(), data: { text: input } }
            : {
                type: 'user/message',
                at: Date.now(),
                data: {
                  text: input.filter((part) => (part as { type?: string }).type === 'text')
                    .map((part) => (part as { text?: string }).text ?? '')
                    .join('\n'),
                  parts: input,
                },
              },
        )

        for (let step = 0; ; step += 1) {
          if (step >= this.maxSteps) {
            loop.session.append({
              type: 'turn/error',
              at: Date.now(),
              data: { reason: 'max-steps', limit: this.maxSteps },
            })
            loop.status = 'failed'
            throw new Error(`coridis/agent-loop: 超过最大步数 ${this.maxSteps}，turn 中止`)
          }
          loop.session.append({ type: 'step/start', at: Date.now(), data: { index: step } })
          const prompt = this.ctx.systemPrompt.assemble()
          const history = loop.session.messages() as readonly LlmMessage[]
          const messages: LlmMessage[] = [
            { role: 'system', content: prompt.text },
            ...history,
          ]

          let text = ''
          const calls: LlmToolCall[] = []
          const stream = this.ctx.llm.stream(
            {
              provider: loop.provider,
              model: loop.model,
              messages,
              tools: prompt.tools.map(toFunctionSchema),
            },
            signal,
          )
          for await (const chunk of stream) {
            if (chunk.type === 'text-delta') text += chunk.text
            else if (chunk.type === 'tool-call') calls.push(chunk.call)
          }

          loop.session.append({
            type: 'assistant/message',
            at: Date.now(),
            data: { text, toolCalls: calls.map((call) => ({ ...call })) },
          })

          if (calls.length === 0) {
            loop.session.append({ type: 'step/end', at: Date.now(), data: { index: step } })
            break
          }

          const batch: ToolCall[] = calls.map((call) => ({
            id: call.id,
            name: call.name,
            arguments: call.arguments,
          }))
          const results = await this.ctx.tools.execute(batch, {
            signal,
            maxConcurrency: this.maxParallel,
          })
          for (const result of results) {
            loop.session.append({
              type: 'tool/result',
              at: Date.now(),
              data: { callId: result.callId, content: result.content, isError: result.isError ?? false },
            })
          }
          loop.session.append({ type: 'step/end', at: Date.now(), data: { index: step } })
        }

        loop.session.append({ type: 'turn/end', at: Date.now(), data: {} })
      }
      loop.status = 'idle'
    } catch (error) {
      loop.status = 'failed'
      throw error
    } finally {
      loop.endTurn()
    }
  }

  private async createAgent(request: AgentCreateRequest): Promise<Agent> {
    const session = this.ctx.sessions.open(request.sessionId)
    return new LoopAgent(this, session, request.provider, request.model || this.defaultModel)
  }
}
