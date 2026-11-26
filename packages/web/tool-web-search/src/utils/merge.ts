import type { WebSearchSource } from '@coridis/web'

/** 按首次出现顺序合并，按 URL 去重，再截到上限。 */
export function mergeSources(
  groups: readonly { readonly sources: readonly WebSearchSource[] }[],
  limit: number,
  alreadyTruncated = false,
): { sources: WebSearchSource[]; truncated: boolean } {
  const seen = new Set<string>()
  const sources: WebSearchSource[] = []
  for (const group of groups) {
    for (const source of group.sources) {
      if (seen.has(source.url)) continue
      seen.add(source.url)
      sources.push(source)
    }
  }

  let truncated = alreadyTruncated
  if (sources.length > limit) {
    sources.length = limit
    truncated = true
  }
  return { sources, truncated }
}
