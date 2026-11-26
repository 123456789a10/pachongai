import type { WebSearchSource } from '@coridis/web'
import type { SearchBackend, ParallelSearchResult, SearchFailure } from './types.js'
import { mergeSources } from './utils/merge.js'
import { resultQuality, type BackendOutcome, type BackendRanker } from './ranking.js'

interface Success {
  readonly queryIndex: number
  readonly backend: string
  readonly sources: readonly WebSearchSource[]
  readonly truncated: boolean
}

interface Pair {
  readonly queryIndex: number
  readonly query: string
  readonly backend: SearchBackend
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * 按优先级检索：先只问排序最前的后端，质量达标就停；不达标再并发询问其余后端。
 *
 * 没有排序器时退化为「全部后端并发」，与旧行为一致。调用方取消时立即抛出。
 */
export async function searchWithPriority(
  queries: readonly string[],
  backends: readonly SearchBackend[],
  options: { readonly limit: number; readonly threshold: number; readonly ranker?: BackendRanker },
  signal: AbortSignal,
): Promise<ParallelSearchResult> {
  if (queries.length === 0 || backends.length === 0) {
    return { sources: [], failures: [], truncated: false }
  }

  const ordered = options.ranker ? options.ranker.order(backends) : backends
  const successes: Success[] = []
  const failures: SearchFailure[] = []
  const outcomes: BackendOutcome[] = []

  if (options.ranker === undefined) {
    const pairs = queries.flatMap((query, queryIndex) =>
      ordered.map((backend) => ({ queryIndex, query, backend })),
    )
    await collect(pairs, options.limit, signal, successes, failures, outcomes)
  } else {
    const primary = await collect(
      queries.map((query, queryIndex) => ({ queryIndex, query, backend: ordered[0]! })),
      options.limit,
      signal,
      successes,
      failures,
      outcomes,
    )

    const escalate = queries
      .map((_, queryIndex) => queryIndex)
      .filter(
        (queryIndex) =>
          !primary.touched.has(queryIndex) ||
          (primary.scores.get(queryIndex) ?? 0) < options.threshold,
      )
    if (escalate.length > 0 && ordered.length > 1) {
      const pairs = escalate.flatMap((queryIndex) =>
        ordered.slice(1).map((backend) => ({ queryIndex, query: queries[queryIndex]!, backend })),
      )
      await collect(pairs, options.limit, signal, successes, failures, outcomes)
    }
  }

  // 取消的调用不计入经验：半途而废的结果不代表后端表现。
  if (signal.aborted) throw signal.reason ?? new Error('检索已取消')
  for (const outcome of outcomes) options.ranker?.record(outcome)

  const rank = new Map(ordered.map((backend, index) => [backend.id, index]))
  const orderedSuccesses = [...successes].sort(
    (left, right) =>
      left.queryIndex - right.queryIndex ||
      (rank.get(left.backend) ?? 0) - (rank.get(right.backend) ?? 0),
  )
  const { sources, truncated } = mergeSources(
    orderedSuccesses,
    options.limit,
    orderedSuccesses.some((success) => success.truncated),
  )
  return { sources, failures, truncated }
}

interface Collected {
  readonly touched: Set<number>
  readonly scores: Map<number, number>
}

async function collect(
  pairs: readonly Pair[],
  limit: number,
  signal: AbortSignal,
  successes: Success[],
  failures: SearchFailure[],
  outcomes: BackendOutcome[],
): Promise<Collected> {
  const settled = await Promise.all(
    pairs.map(async (pair) => {
      const startedAt = Date.now()
      try {
        const result = await pair.backend.search(pair.query, limit, signal)
        return { pair, ok: true as const, result, ms: Date.now() - startedAt }
      } catch (error) {
        return { pair, ok: false as const, error, ms: Date.now() - startedAt }
      }
    }),
  )

  const touched = new Set<number>()
  const scores = new Map<number, number>()
  for (const outcome of settled) {
    const { pair, ms } = outcome
    if (outcome.ok) {
      const quality = resultQuality(outcome.result.sources)
      successes.push({
        queryIndex: pair.queryIndex,
        backend: pair.backend.id,
        sources: outcome.result.sources,
        truncated: outcome.result.truncated,
      })
      outcomes.push({
        backend: pair.backend.id,
        ok: true,
        quality,
        ms,
        at: Date.now(),
      })
      touched.add(pair.queryIndex)
      scores.set(pair.queryIndex, Math.max(scores.get(pair.queryIndex) ?? 0, quality))
    } else {
      failures.push({
        query: pair.query,
        backend: pair.backend.id,
        message: describe(outcome.error),
      })
      outcomes.push({
        backend: pair.backend.id,
        ok: false,
        quality: 0,
        ms,
        at: Date.now(),
      })
    }
  }

  return { touched, scores }
}
