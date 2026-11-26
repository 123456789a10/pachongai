import type { WebSearchProvider } from '@coridis/web'
import type { SearchBackend } from '../types.js'

/** 把 `ctx.web` 的搜索 provider 收窄成本工具的后端形态。 */
export function providerBackend(provider: WebSearchProvider): SearchBackend {
  return {
    id: provider.id,
    search(query, limit, signal) {
      return provider.search({ query, maxResults: limit }, signal)
    },
  }
}
