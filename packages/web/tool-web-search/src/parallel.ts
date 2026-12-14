import type { WebSearchSource } from '@coridis/web'
import type { SearchBackend, ParallelSearchResult, SearchFailure } from './types.js'
import { mergeSources } from './utils/merge.js'
import { relevanceOf, queryKind, type QueryKind } from './relevance.js'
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
  readonly kind: QueryKind
  readonly backend: SearchBackend
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * 按优先级检索：每个检索词一次只问最合适的那个后端。
 *
 * 排序查调用时按查询语言取经验（中文、英文分别积累），选出该语言下历史表现最好的
 * 后端。只有它失败或返回空结果才换下一个；质量分与相关性分只用于积累经验，
 * 不触发额外请求——每次请求都要计费。
 *
 * 没有排序器时全部后端并发（旧行为）。调用方取消时立即抛出。
 */
export async function searchWithPriority(
  queries: readonly string[],
  backends: readonly SearchBackend[],
  options: {
    readonly limit: number
    readonly ranker?: BackendRanker
    /** 调用方的取消信号。与 `signal` 分开传，工具自身超时不应整批作废。 */
    readonly cancel?: AbortSignal
  },
  signal: AbortSignal,
): Promise<ParallelSearchResult> {
  if (queries.length === 0 || backends.length === 0) {
    return { sources: [], failures: [], truncated: false }
  }

  const nonEmpty = [...new Set(queries.map((query) => query.trim()).filter(Boolean))]
  // 调用方取消时立即停手，不再继续问下一个后端
  const cancel = options.cancel
  const stopped = (): boolean => cancel !== undefined && cancel.aborted
  const kinds = nonEmpty.map((query) => queryKind(query))
  const successes: Success[] = []
  const failures: SearchFailure[] = []
  const outcomes: BackendOutcome[] = []

  if (options.ranker === undefined) {
    const pairs = nonEmpty.flatMap((query, queryIndex) =>
      backends.map((backend) => ({ queryIndex, query, kind: kinds[queryIndex]!, backend })),
    )
    await collect(pairs, options.limit, signal, successes, failures, outcomes)
  } else {
    // 每个检索词单独排序：中文词与英文词的最优后端可能不同。
    const plans = nonEmpty.map((query, queryIndex) => {
      const kind = kinds[queryIndex]!
      return {
        queryIndex,
        query,
        kind,
        ordered: options.ranker!.order(backends, kind),
        unsampled: options.ranker!.unsampled(backends, kind),
        asked: new Set<string>(),
      }
    })

    const run = async (indexes: readonly number[], pick: (index: number) => readonly SearchBackend[]): Promise<readonly number[]> => {
      const pairs = indexes.flatMap((index) => {
        const plan = plans[index]!
        return pick(index).map((backend) => {
          plan.asked.add(backend.id)
          return { queryIndex: plan.queryIndex, query: plan.query, kind: plan.kind, backend }
        })
      })
      const collected = await collect(pairs, options.limit, signal, successes, failures, outcomes)
      return indexes.filter((index) => !collected.touched.has(index))
    }

    // 暖机：还有后端没被这个语言采样过时，一次问齐。同一个新后端在多种检索词
    // 之间只问一次，之后各语言都按经验选，不再发散。
    const seen = new Set<string>()
    const warmups = plans.map((plan) => {
      const batch: SearchBackend[] = []
      for (const backend of plan.unsampled) {
        const key = `${plan.kind}:${backend.id}`
        if (seen.has(key)) continue
        seen.add(key)
        batch.push(backend)
      }
      return batch
    })
    const warmIndexes = warmups.flatMap((batch, index) => (batch.length > 0 ? [index] : []))
    await run(warmIndexes, (index) => warmups[index]!)

    // 没拿到结果的检索词（含暖机没覆盖到的），按排序依次换下一个未问过的后端。
    // 「拿到结果」以非空来源为准：空结果不算命中，要继续换。
    const answered = new Set(
      successes.filter((success) => success.sources.length > 0).map((success) => success.queryIndex),
    )
    let unmet: readonly number[] = plans
      .map((plan) => plan.queryIndex)
      .filter((index) => !answered.has(index))
    // 下一个后端也只在还有时间时才问：工具自身的超时会让这一个请求失败，
    // 但已经拿到的摘要必须留下。
    for (let round = 0; round < backends.length && unmet.length > 0; round += 1) {
      if (stopped() || signal.aborted) break
      const next = unmet.filter((index) =>
        plans[index]!.ordered.some((candidate) => !plans[index]!.asked.has(candidate.id)),
      )
      if (next.length === 0) break
      unmet = await run(next, (index) => {
        const plan = plans[index]!
        const backend = plan.ordered.find((candidate) => !plan.asked.has(candidate.id))
        return backend === undefined ? [] : [backend]
      })
    }
  }

  // 工具自己的超时只丢超时的那些请求，已经拿到的摘要照常交回；
  // 调用方取消（Ctrl-C、整轮预算耗尽）才整批作废。
  const cancelled = cancel ?? signal
  if (cancelled.aborted) {
    throw cancelled.reason ?? new Error('检索已取消')
  }
  for (const outcome of outcomes) options.ranker?.record(outcome)

  const orderedSuccesses = [...successes].sort((left, right) => left.queryIndex - right.queryIndex)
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
        // 经验记综合分：结构与相关性各占一半。只看结构，所有后端都是满分；
        // 只看相关性，会忽略「压根没返回几条」的后端。
        quality: 0.5 * quality + 0.5 * relevanceOf(outcome.result.sources, pair.query),
        ms,
        kind: pair.kind,
        at: Date.now(),
      })
      // 只有拿到结果才算命中；空结果要继续换下一个后端
      if (outcome.result.sources.length > 0) touched.add(pair.queryIndex)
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
        kind: pair.kind,
        at: Date.now(),
      })
    }
  }

  return { touched, scores }
}
