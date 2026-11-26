import type { WebSearchProvider } from '@coridis/web'
import type { SearchBackend } from '../types.js'
import { providerBackend } from './provider.js'

/**
 * 选出本次参与检索的后端。
 *
 * 配置了 id 时按配置顺序取用，未注册或不可用的 id 跳过；全部落空视为配置错误。
 * 未配置时使用全部可用后端。
 */
export function resolveBackends(
  providers: readonly WebSearchProvider[],
  configured: readonly string[],
): SearchBackend[] {
  const usable = providers.filter((provider) => provider.available())
  if (configured.length === 0) return usable.map(providerBackend)

  const byId = new Map(usable.map((provider) => [provider.id, provider]))
  const picked = configured.flatMap((id) => {
    const provider = byId.get(id)
    return provider === undefined ? [] : [providerBackend(provider)]
  })
  if (picked.length === 0) {
    throw new Error(`配置的搜索后端都不可用：${configured.join(', ')}`)
  }
  return picked
}
