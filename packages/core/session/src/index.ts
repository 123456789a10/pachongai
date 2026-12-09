/**
 * Session Service Definition：追加式会话事件日志（`ctx.sessions`）。
 *
 * 核心不变量：模型可见 ⇔ 已记录。凡是进入模型请求的输入，都必须能从本日志重建；
 * fork、resume、transcript 与遥测都从同一份事件派生。
 *
 * @module @coridis/session
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { randomUUID } from 'node:crypto'

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessions: SessionStore
  }
}

/** 会话日志中的一条不可变事件。`type` 是判别标签，`data` 由该事件的拥有者定义。 */
export interface SessionEvent {
  readonly type: string
  /** 事件提交时间（epoch ms）。 */
  readonly at: number
  readonly data?: unknown
}

/** 一个会话的追加句柄与只读视图。 */
export interface Session {
  readonly id: string
  readonly events: readonly SessionEvent[]
  /** 追加一条事件。写入后不可修改。 */
  append(event: SessionEvent): void
  /** 从日志投影出模型历史。派生必须是纯函数。 */
  messages(): readonly unknown[]
}

/** 会话服务配置。 */
export interface Config {
  /** 会话数据目录。进程内骨架阶段不落盘。 */
  root?: string
}

export const Config: z<Config> = z.object({
  root: z.string().default('.coridis/sessions'),
})

/** 从事件投影出的最小模型消息形状；避免 core 反向依赖 llm 包。 */
interface ProjectedMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool'
  /** 纯文本，或图文混排的内容块数组（`user/message` 事件带 `parts` 时）。 */
  readonly content: string | readonly unknown[]
  readonly toolCalls?: readonly unknown[]
  readonly toolCallId?: string
}

class InMemorySession implements Session {
  readonly id: string
  private log: SessionEvent[] = []

  constructor(id: string) {
    this.id = id
  }

  get events(): readonly SessionEvent[] {
    return this.log
  }

  append(event: SessionEvent): void {
    this.log.push(Object.freeze({ ...event, at: event.at || Date.now() }))
  }

  messages(): readonly ProjectedMessage[] {
    const out: ProjectedMessage[] = []
    for (const event of this.log) {
      const data = event.data as Record<string, unknown> | undefined
      switch (event.type) {
        case 'user/message': {
          // 带图片的轮次把内容块一起记下来：模型看到过的输入必须能从日志原样重建
          const parts = data?.['parts'] as readonly unknown[] | undefined
          out.push({
            role: 'user',
            content: parts?.length ? parts : String(data?.['text'] ?? ''),
          })
          break
        }
        case 'assistant/message':
          out.push({
            role: 'assistant',
            content: String(data?.['text'] ?? ''),
            toolCalls: (data?.['toolCalls'] as readonly unknown[] | undefined) ?? undefined,
          })
          break
        case 'tool/result':
          out.push({
            role: 'tool',
            content: String(data?.['content'] ?? ''),
            toolCallId: String(data?.['callId'] ?? ''),
          })
          break
        default:
          break
      }
    }
    return out
  }
}

/** 会话注册表与事件日志服务。 */
export default class SessionStore extends Service {
  static Config = Config

  private readonly store = new Map<string, InMemorySession>()

  constructor(ctx: Context, config: Config) {
    super(ctx, 'sessions')
    void config
    // 进程内会话表；后续由 session-persistence-jsonl 之类的插件接管落盘。
    ctx.effect(() => () => {
      this.store.clear()
    }, 'sessions:store')
  }

  /** 创建空会话。 */
  create(): Session {
    const session = new InMemorySession(randomUUID())
    this.store.set(session.id, session)
    return session
  }

  /** 按 id 打开已有会话。 */
  open(id: string): Session {
    const session = this.store.get(id)
    if (!session) throw new Error(`coridis/session: 找不到会话 ${id}`)
    return session
  }

  /** 枚举全部会话 id。 */
  list(): readonly string[] {
    return [...this.store.keys()]
  }
}
