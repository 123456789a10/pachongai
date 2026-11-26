import z from '@deepseek-ai/schemastery'

export interface Config {
  /**
   * 参与并行检索的后端 id（即 `ctx.web` 的搜索 provider id）。
   * 留空表示使用全部可用后端。
   */
  backends?: string[]
  /** 合并后的结果上限，模型不可调。 */
  maxResults?: number
  /** 一次调用接受的检索词上限。 */
  maxQueries?: number
  /** 单次工具调用超时（ms）。 */
  timeoutMs?: number
}

export const Config: z<Config> = z.object({
  backends: z.array(z.string()).default([]),
  maxResults: z.number().step(1).min(1).default(10),
  maxQueries: z.number().step(1).min(1).default(10),
  timeoutMs: z.number().step(1).min(1).default(30_000),
})

/** 已解析的配置，所有字段都有确定值，供执行路径直接使用。 */
export interface SearchSettings {
  readonly backends: readonly string[]
  readonly maxResults: number
  readonly maxQueries: number
  readonly timeoutMs: number
}

export function createSearchConfig(config: Config = {}): SearchSettings {
  return {
    backends: config.backends ?? [],
    maxResults: config.maxResults ?? 10,
    maxQueries: config.maxQueries ?? 10,
    timeoutMs: config.timeoutMs ?? 30_000,
  }
}
