import type { WebSearchSource } from '@coridis/web'
import type { SearchBackend, ParallelSearchResult, SearchFailure } from './types.js'
import { mergeSources } from './utils/merge.js'

interface Success {
  readonly query: string
  readonly backend: string
  readonly sources: readonly WebSearchSource[]
  readonly truncated: boolean
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * 把每个检索词并行发往每个后端，汇总结果与失败。
 *
 * 单个组合失败只记入 `failures`；调用方取消时立即抛出，不再等待其余组合。
 */
export async function searchParallel(
  queries: readonly string[],
  backends: readonly SearchBackend[],
  limit: number,
  signal: AbortSignal,
): Promise<ParallelSearchResult> {
  const combinations = queries.flatMap((query) =>
    backends.map(async (backend): Promise<Success> => {
      const result = await backend.search(query, limit, signal)
      return {
        query,
        backend: backend.id,
        sources: result.sources,
        truncated: result.truncated,
      }
    }),
  )

  const settled = await Promise.allSettled(combinations)
  if (signal.aborted) throw signal.reason ?? new Error('检索已取消')

  const successes: Success[] = []
  const failures: SearchFailure[] = []
  for (const [index, outcome] of settled.entries()) {
    const query = queries[Math.floor(index / backends.length)]!
    const backend = backends[index % backends.length]!.id
    if (outcome.status === 'fulfilled') {
      successes.push(outcome.value)
    } else {
      failures.push({ query, backend, message: describe(outcome.reason) })
    }
  }

  const { sources, truncated } = mergeSources(
    successes,
    limit,
    successes.some((success) => success.truncated),
  )
  return { sources, failures, truncated }
}
