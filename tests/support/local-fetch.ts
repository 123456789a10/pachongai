import type { Context } from '@deepseek-ai/cordis'
import type {} from '@coridis/web'

/**
 * 测试用抓取后端：用 Node 内建 `fetch` 直连本地服务器。
 *
 * 只服务于采集链路测试（分页、事件），不参与默认装配。
 */
export function registerLocalFetch(ctx: Context): void {
  ctx.web.registerFetchProvider({
    id: 'local',
    available: () => true,
    async fetch(request, signal) {
      const response = await fetch(request.url, { signal })
      return {
        url: request.url,
        finalUrl: response.url,
        status: response.status,
        contentType: response.headers.get('content-type') ?? undefined,
        text: await response.text(),
      }
    },
  })
}
