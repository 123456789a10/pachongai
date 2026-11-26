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

/**
 * 按质量分维护后端优先级。
 *
 * 每次检索后把该后端的质量分并入指数移动平均；查询时按平均分降序排列，
 * 分数相同则保持配置顺序，因此冷启动时仍是部署方给定的先后。
 */
export class BackendRanker {
  private readonly scores = new Map<string, number>()

  constructor(private readonly alpha = 0.5) {}

  order<T extends { readonly id: string }>(backends: readonly T[]): T[] {
    return backends
      .map((backend, index) => ({ backend, index }))
      .sort((left, right) => {
        const delta = this.score(right.backend.id) - this.score(left.backend.id)
        return delta === 0 ? left.index - right.index : delta
      })
      .map((entry) => entry.backend)
  }

  record(id: string, quality: number): void {
    const previous = this.scores.get(id)
    this.scores.set(
      id,
      previous === undefined ? quality : previous * (1 - this.alpha) + quality * this.alpha,
    )
  }

  score(id: string): number {
    return this.scores.get(id) ?? 0
  }
}
