import z from '@deepseek-ai/schemastery'

export interface Config {
  /**
   * 参与的搜索后端 id（即 `ctx.web` 的搜索 provider id）。
   * 留空表示使用全部可用后端；质量优先模式下数组顺序即冷启动优先级。
   */
  backends?: string[]
  /** 合并后的结果上限，模型不可调。 */
  maxResults?: number
  /** 一次调用接受的检索词上限。 */
  maxQueries?: number
  /** 单次工具调用超时（ms）。 */
  timeoutMs?: number
  /** 是否按检索质量调整后端优先级；关闭后并发询问全部后端。 */
  quality?: boolean
  /** 每次检索至少并发询问几个后端；1 表示只问排在最前的那个。 */
  minBackends?: number
  /** 首轮结果低于该质量分时，升级到其余后端。取值范围 0～1。 */
  qualityThreshold?: number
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
  timeoutMs: z.number().step(1).min(1).default(30_000),
  quality: z.boolean().default(true),
  minBackends: z.number().step(1).min(1).default(2),
  qualityThreshold: z.number().min(0).max(1).default(0.7),
  memoryPath: z.string().default('.dsh/memory/search-backends.json'),
  persist: z.boolean().default(true),
  exploreEvery: z.number().step(1).min(0).default(10),
})

/** 已解析的配置，所有字段都有确定值，供执行路径直接使用。 */
export interface SearchSettings {
  readonly backends: readonly string[]
  readonly maxResults: number
  readonly maxQueries: number
  readonly timeoutMs: number
  readonly quality: boolean
  readonly minBackends: number
  readonly qualityThreshold: number
  readonly memoryPath: string
  readonly persist: boolean
  readonly exploreEvery: number
}

export function createSearchConfig(config: Config = {}): SearchSettings {
  return {
    backends: config.backends ?? [],
    maxResults: config.maxResults ?? 10,
    maxQueries: config.maxQueries ?? 10,
    timeoutMs: config.timeoutMs ?? 30_000,
    quality: config.quality ?? true,
    minBackends: config.minBackends ?? 2,
    qualityThreshold: config.qualityThreshold ?? 0.7,
    memoryPath: config.memoryPath ?? '.dsh/memory/search-backends.json',
    persist: config.persist ?? true,
    exploreEvery: config.exploreEvery ?? 10,
  }
}
