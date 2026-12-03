import type { WebSearchSource } from '@coridis/web'

/**
 * 合并多个后端的结果：同一检索词内按后端轮流取一条，再进入下一个检索词。
 *
 * 直接按后端顺序拼接时，排在最前的后端若返回满额，后面的后端一条也进不来，
 * 并发询问就失去意义。轮流取保证每个后端都有机会出现在前几条里。
 */
export function mergeSources(
  groups: readonly { readonly sources: readonly WebSearchSource[] }[],
  limit: number,
  alreadyTruncated = false,
): { sources: WebSearchSource[]; truncated: boolean } {
  const seen = new Set<string>()
  const sources: WebSearchSource[] = []
  const cursors = groups.map(() => 0)
  let remaining = groups.some((group) => group.sources.length > 0)

  while (sources.length < limit && remaining) {
    remaining = false
    for (let index = 0; index < groups.length && sources.length < limit; index += 1) {
      const group = groups[index]!
      let cursor = cursors[index]!
      while (cursor < group.sources.length && seen.has(group.sources[cursor]!.url)) cursor += 1
      if (cursor < group.sources.length) {
        const source = group.sources[cursor]!
        seen.add(source.url)
        sources.push(source)
        cursor += 1
        remaining = true
      }
      cursors[index] = cursor
    }
  }

  const truncated = alreadyTruncated || groups.some((group, index) => cursors[index]! < group.sources.length)
  return { sources, truncated }
}
