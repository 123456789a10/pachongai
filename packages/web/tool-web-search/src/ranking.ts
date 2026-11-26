import type { WebSearchSource } from '@coridis/web'

/** 来源主机的口径与展示一致：解析失败时退回原串。 */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

/**
 * 单次检索的结果质量分，取值 0～1。
 *
 * 由三项加权：条数（最多按 3 条计满）、标题与摘要的完整度、来源主机多样性。
 * 空结果是 0，三项都满时是 1。
 */
export function resultQuality(sources: readonly WebSearchSource[]): number {
  if (sources.length === 0) return 0
  const coverage = Math.min(sources.length, 3) / 3
  const titled = sources.filter((source) => source.title !== undefined && source.title.length > 0).length / sources.length
  const summarized = sources.filter((source) => Boolean(source.summary || source.snippet)).length / sources.length
  const hosts = new Set(sources.map((source) => hostOf(source.url)))
  const diversity = hosts.size / sources.length
  return 0.6 * coverage + 0.25 * ((titled + summarized) / 2) + 0.15 * diversity
}

/** 一次后端尝试的结果。失败也记录，长期不可用的后端因此会自然下沉。 */
export interface BackendOutcome {
  readonly backend: string
  readonly ok: boolean
  /** 成功检索的质量分；失败固定为 0。 */
  readonly quality: number
  /** 本次请求耗时（ms）。 */
  readonly ms: number
  /** 记录时间；缺省为当前时间。 */
  readonly at?: number
}

/** 持久化的后端统计。只含聚合值，不含检索词、结果内容或错误文本。 */
export interface BackendStats {
  /** 成功检索质量分的指数移动平均。 */
  quality: number
  calls: number
  failures: number
  totalMs: number
  /** 最后一次尝试的时间戳，用于探索最久未用的后端。 */
  lastAt: number
}

export interface BackendRankerOptions {
  /** 质量分指数移动平均的平滑系数。 */
  readonly alpha?: number
  /** 每隔多少次排序尝试一次最久未用的后端；0 关闭。 */
  readonly exploreEvery?: number
  /** 尚未尝试过的后端的先验分。 */
  readonly prior?: number
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value))
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 按历史表现维护后端优先级。
 *
 * 每个后端记录成功检索的质量分 EWMA 与成功率，排序分为二者乘积：质量高但经常
 * 失败的后端不会因为少数成功而长期占据首位。未尝试过的后端使用先验分，冷启动
 * 时全部同分，按配置顺序决胜。
 *
 * 每 `exploreEvery` 次排序把最久未用的后端提到首位，给新后端和状态变化留出
 * 采样机会；否则一个早期成功的后端可能永远不再被验证。
 */
export class BackendRanker {
  private readonly stats = new Map<string, BackendStats>()
  private readonly alpha: number
  private readonly exploreEvery: number
  private readonly prior: number
  private orders = 0

  constructor(options: BackendRankerOptions = {}) {
    this.alpha = options.alpha ?? 0.5
    this.exploreEvery = options.exploreEvery ?? 0
    this.prior = options.prior ?? 0.5
  }

  order<T extends { readonly id: string }>(backends: readonly T[]): T[] {
    const indexed = backends.map((backend, index) => ({ backend, index }))
    indexed.sort((left, right) => {
      const delta = this.score(right.backend.id) - this.score(left.backend.id)
      return delta === 0 ? left.index - right.index : delta
    })
    const ordered = indexed.map((entry) => entry.backend)

    this.orders += 1
    if (this.exploreEvery === 0 || ordered.length < 2 || this.orders % this.exploreEvery !== 0) {
      return ordered
    }

    const position = new Map(backends.map((backend, index) => [backend.id, index]))
    const candidate = [...backends].sort(
      (left, right) =>
        this.lastAt(left.id) - this.lastAt(right.id) ||
        (position.get(left.id) ?? 0) - (position.get(right.id) ?? 0),
    )[0]!
    if (candidate.id === ordered[0]!.id) return ordered
    return [candidate, ...ordered.filter((backend) => backend.id !== candidate.id)]
  }

  record(outcome: BackendOutcome): void {
    const stats = this.stats.get(outcome.backend) ?? {
      quality: 0,
      calls: 0,
      failures: 0,
      totalMs: 0,
      lastAt: 0,
    }
    stats.calls += 1
    stats.totalMs += Math.max(0, outcome.ms)
    stats.lastAt = outcome.at ?? Date.now()

    if (outcome.ok) {
      const successes = stats.calls - stats.failures
      const quality = clamp(outcome.quality)
      stats.quality =
        successes === 1 ? quality : stats.quality * (1 - this.alpha) + quality * this.alpha
    } else {
      stats.failures += 1
    }

    this.stats.set(outcome.backend, stats)
  }

  /** 排序分：质量 EWMA × 成功率；未尝试过的后端取先验分。 */
  score(id: string): number {
    const stats = this.stats.get(id)
    if (!stats || stats.calls === 0) return this.prior
    const successRate = (stats.calls - stats.failures) / stats.calls
    return stats.quality * successRate
  }

  /** 可持久化的聚合快照。 */
  snapshot(): Record<string, BackendStats> {
    return Object.fromEntries([...this.stats].map(([id, stats]) => [id, { ...stats }]))
  }

  /** 从持久化数据恢复；无法识别的条目跳过，不影响其余后端。 */
  restore(data: unknown): void {
    this.stats.clear()
    if (typeof data !== 'object' || data === null) return

    for (const [id, value] of Object.entries(data)) {
      if (typeof value !== 'object' || value === null) continue
      const record = value as Record<string, unknown>
      const quality = finite(record.quality)
      const calls = finite(record.calls)
      const failures = finite(record.failures)
      const totalMs = finite(record.totalMs)
      const lastAt = finite(record.lastAt)
      if (quality === undefined || calls === undefined || failures === undefined) continue
      if (totalMs === undefined || lastAt === undefined) continue
      if (calls < 0 || failures < 0 || failures > calls || totalMs < 0 || lastAt < 0) continue
      this.stats.set(id, { quality: clamp(quality), calls, failures, totalMs, lastAt })
    }
  }

  private lastAt(id: string): number {
    return this.stats.get(id)?.lastAt ?? 0
  }
}
