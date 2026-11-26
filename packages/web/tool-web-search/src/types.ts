import type { WebSearchResult, WebSearchSource } from '@coridis/web'

/** 一个搜索后端的已解析形态：`id` 用于失败归因，`search` 只负责一次查询。 */
export interface SearchBackend {
  readonly id: string
  search(query: string, limit: number, signal: AbortSignal): Promise<WebSearchResult>
}

/** 单次查询在某个后端上的失败，不阻断同一调用的其他组合。 */
export interface SearchFailure {
  readonly query: string
  readonly backend: string
  readonly message: string
}

export interface ParallelSearchResult {
  readonly sources: readonly WebSearchSource[]
  readonly failures: readonly SearchFailure[]
  readonly truncated: boolean
}

export interface SearchArgs {
  queries: string[]
}
