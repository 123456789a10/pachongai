/**
 * Agent Service Definition：Agent 接口、活动注册表与 `agent/*` 实时事件（`ctx.agents`）。
 *
 * Agent 是「一次会话的执行句柄」。它持有 inbox、当前 step 状态与取消信号；
 * 具体驱动由 `@coridis/agent-loop` 实现，本包只定义契约与注册表。
 *
 * @module @coridis/agent
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { Session } from '@coridis/session'

declare module '@deepseek-ai/cordis' {
  interface Context {
    agents: AgentRegistry
  }

  interface Events {
    /** 新 Agent 已完成初始化。@mode emit */
    'agent/created'(agent: Agent): void
    /** Agent 的可见状态发生变化。@mode emit */
    'agent/status'(agent: Agent, status: AgentStatus): void
  }
}

export type AgentStatus = 'idle' | 'running' | 'failed'

/** 送入 inbox 的一条用户输入：文本，或图文混排的内容块。 */
export type AgentInput = string | readonly unknown[]

/** 一个会话在内存中的执行句柄。 */
export interface Agent {
  readonly id: string
  readonly session: Session
  readonly status: AgentStatus
  /** 把一条用户消息送入 inbox；会唤醒一个 turn。传块数组时图文混排。 */
  send(text: AgentInput): Promise<void>
  /** 取消当前 step 与 turn。 */
  cancel(): void
  /** 当前使用的 provider 名。 */
  readonly provider: string
  /** 当前使用的模型 id。 */
  readonly model: string
  /** 切换本会话的 provider 与模型，下一次请求生效。 */
  setModel(provider: string, model: string): void
}

/** 创建 Agent 所需的静态选择。 */
export interface AgentCreateRequest {
  readonly sessionId: string
  readonly provider: string
  readonly model: string
  /** 工具执行的工作目录。 */
  readonly cwd?: string
}

/** 驱动方提供的工厂：`agent-loop` 在启动时注入。 */
export type AgentFactory = (request: AgentCreateRequest) => Promise<Agent>

/** 活动 Agent 注册表。 */
export default class AgentRegistry extends Service {
  static inject = ['sessions']

  private readonly agents = new Map<string, Agent>()
  private factory: AgentFactory | undefined

  constructor(ctx: Context) {
    super(ctx, 'agents')
  }

  /** 由驱动插件注入构造方式；返回 disposer。 */
  setFactory(factory: AgentFactory | undefined): () => void {
    const previous = this.factory
    this.factory = factory
    return () => {
      this.factory = previous
    }
  }

  /** 创建并注册一个 Agent；初始化失败时必须回滚。 */
  async create(request: AgentCreateRequest): Promise<Agent> {
    if (!this.factory) throw new Error('coridis/agent: 没有可用的 Agent 驱动')
    const agent = await this.factory(request)
    this.agents.set(agent.id, agent)
    this.ctx.emit('agent/created', agent)
    return agent
  }

  get(id: string): Agent | undefined {
    return this.agents.get(id)
  }

  list(): readonly Agent[] {
    return [...this.agents.values()]
  }

  /** 按会话查找。 */
  findBySession(sessionId: string): Agent | undefined {
    return [...this.agents.values()].find((agent) => agent.session.id === sessionId)
  }

}
