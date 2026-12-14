import z from '@deepseek-ai/schemastery'

export interface Config {
  /**
   * 参与的搜索后端 id（即 `ctx.web` 的搜索 provider id）。
   * 留空表示使用全部可用后端；quality 模式下数组顺序即冷启动优先级。
   */
  backends?: string[]
  /** 合并后的结果上限，模型不可调。 */
  maxResults?: number
  /** 一次调用接受的检索词上限。 */
  maxQueries?: number
  /**
   * 一轮内真正发出去的检索词总数上限。
   *
   * 实测有一题为了锁定一个实时计数，把 21526 / 21527 / 21528 / 21530 各搜一遍，
   * 14 步、37 万 token，占全场六成五。检索去重按整串匹配，拦不住这种换数字的试探；
   * 总量上限是最后一道闸。0 表示不限制。
   */
  maxQueriesPerTurn?: number
  /** 单次工具调用超时（ms）。 */
  timeoutMs?: number
  /** 是否按历史表现选择后端；关闭后并发询问全部后端。 */
  quality?: boolean
  /** 后端经验文件路径，相对于启动目录；留空关闭持久化。 */
  memoryPath?: string
  /** 是否把后端经验写入磁盘；关闭后只在当前进程内累积。 */
  persist?: boolean
  /** 每隔多少次检索尝试一次最久未用的后端；0 关闭。 */
  exploreEvery?: number
}

export const Config: z<Config> = z.object({
  backends: z.array(z.string()).default([]),
  maxResults: z.number().step(1).min(1).default(10),
  maxQueries: z.number().step(1).min(1).default(10),
  maxQueriesPerTurn: z.number().step(1).min(0).default(24),
  timeoutMs: z.number().step(1).min(1).default(30_000),
  quality: z.boolean().default(true),
  memoryPath: z.string().default('.dsh/memory/search-backends.json'),
  persist: z.boolean().default(true),
  exploreEvery: z.number().step(1).min(0).default(10),
})

/** 已解析的配置，所有字段都有确定值，供执行路径直接使用。 */
export interface SearchSettings {
  readonly backends: readonly string[]
  readonly maxResults: number
  readonly maxQueries: number
  readonly maxQueriesPerTurn: number
  readonly timeoutMs: number
  readonly quality: boolean
  readonly memoryPath: string
  readonly persist: boolean
  readonly exploreEvery: number
}

export function createSearchConfig(config: Config = {}): SearchSettings {
  return {
    backends: config.backends ?? [],
    maxResults: config.maxResults ?? 10,
    maxQueries: config.maxQueries ?? 10,
    maxQueriesPerTurn: config.maxQueriesPerTurn ?? 24,
    timeoutMs: config.timeoutMs ?? 30_000,
    quality: config.quality ?? true,
    memoryPath: config.memoryPath ?? '.dsh/memory/search-backends.json',
    persist: config.persist ?? true,
    exploreEvery: config.exploreEvery ?? 10,
  }
}
