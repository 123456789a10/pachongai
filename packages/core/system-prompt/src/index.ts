/**
 * System Prompt Service Definition：提示词分段与工具 schema 的组装（`ctx.systemPrompt`）。
 *
 * 每个插件通过 `section()` 贡献一段可回退的提示词；工具注册表把当前 Agent 可见的
 * 工具 schema 投影进同一次组装，模型看到的工具集因此与执行时一致。
 *
 * @module @coridis/system-prompt
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ToolSchema } from '@coridis/tools'

declare module '@deepseek-ai/cordis' {
  interface Context {
    systemPrompt: SystemPrompt
  }
}

/** 一段有序提示词。`order` 越小越靠前。 */
export interface PromptSection {
  readonly name: string
  readonly order: number
  readonly text: string
}

/** 一次模型请求的提示词组装结果。 */
export interface AssembledPrompt {
  readonly text: string
  readonly tools: readonly ToolSchema[]
}

export interface Config {
  /** 是否注入 harness 身份段。 */
  includeHarnessIdentity?: boolean
  /** 产品自定义前缀。 */
  personaPrefix?: string
}

export const Config: z<Config> = z.object({
  includeHarnessIdentity: z.boolean().default(true),
  personaPrefix: z.string().default(''),
})

const IDENTITY = [
  '你是 coridis，一个在终端里运行的最小 agent harness。',
  '你可以调用工具读取文件、检索与抓取网页。',
  '先想清楚再动手：需要外部信息时调用工具，不要凭空编造。',
].join('\n')

/** 提示词段注册表与组装器。 */
export default class SystemPrompt extends Service {
  static inject = ['tools']
  static Config = Config

  private readonly sections = new Map<string, PromptSection>()
  private readonly prefix: string

  constructor(ctx: Context, config: Config) {
    super(ctx, 'systemPrompt')
    this.prefix = config.personaPrefix ?? ''
    if (config.includeHarnessIdentity !== false) {
      this.sections.set('harness', { name: 'harness', order: 0, text: IDENTITY })
    }
  }

  /** 贡献一段提示词。返回的 disposer 由调用方 fiber 持有。 */
  section(section: PromptSection): () => void {
    const previous = this.sections.get(section.name)
    this.sections.set(section.name, section)
    return () => {
      if (previous) this.sections.set(section.name, previous)
      else this.sections.delete(section.name)
    }
  }

  /** 为一次模型步骤组装完整提示词与工具 schema。 */
  assemble(): AssembledPrompt {
    const ordered = [...this.sections.values()].sort((a, b) => a.order - b.order)
    const parts = ordered.map((section) => section.text).filter((text) => text.length > 0)
    if (this.prefix) parts.unshift(this.prefix)
    return { text: parts.join('\n\n'), tools: this.ctx.tools.schemas() }
  }
}
