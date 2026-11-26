import z from '@deepseek-ai/schemastery'

export interface Config {
  /** 经验文件路径，相对于启动目录。 */
  storagePath?: string
  /** 旧版经验文件；新文件不存在时一次性读入。留空关闭迁移。 */
  legacyPath?: string
  /** 是否把经验写入磁盘；关闭后只在当前进程内累积。 */
  persist?: boolean
  /** 是否把经验段注入系统提示词。 */
  prompt?: boolean
  /** 是否在重复失败的工具结果后追加一行经验提示。 */
  failureHint?: boolean
  /** 至少调用多少次才出现在提示词里。 */
  minCalls?: number
  /** 提示词最多列出多少个工具。 */
  maxTools?: number
  /** 经验段的字符预算。 */
  maxPromptChars?: number
}

export const Config: z<Config> = z.object({
  storagePath: z.string().default('.dsh/memory/tool-experience.json'),
  legacyPath: z.string().default('.coridis/experience/tools.json'),
  persist: z.boolean().default(true),
  prompt: z.boolean().default(true),
  failureHint: z.boolean().default(true),
  minCalls: z.number().step(1).min(1).default(2),
  maxTools: z.number().step(1).min(1).default(6),
  maxPromptChars: z.number().step(1).min(80).default(900),
})

/** 已解析的配置，所有字段都有确定值。 */
export interface Settings {
  readonly storagePath: string
  readonly legacyPath: string
  readonly persist: boolean
  readonly prompt: boolean
  readonly failureHint: boolean
  readonly minCalls: number
  readonly maxTools: number
  readonly maxPromptChars: number
}

export function createSettings(config: Config = {}): Settings {
  return {
    storagePath: config.storagePath ?? '.dsh/memory/tool-experience.json',
    legacyPath: config.legacyPath ?? '.coridis/experience/tools.json',
    persist: config.persist ?? true,
    prompt: config.prompt ?? true,
    failureHint: config.failureHint ?? true,
    minCalls: config.minCalls ?? 2,
    maxTools: config.maxTools ?? 6,
    maxPromptChars: config.maxPromptChars ?? 900,
  }
}
