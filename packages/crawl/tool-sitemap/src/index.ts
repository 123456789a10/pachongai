/**
 * 面向模型的 `discover_urls` 工具（消费 `ctx.web` 与 `ctx.robots`）。
 *
 * 从 robots.txt 声明的 Sitemap 与常见站点地图地址（`/sitemap.xml`）里提取公开
 * 页面地址，并按 robots 判定过滤。只做「站点主动公开的地址清单」，不做全网扫描、
 * 不做站内爬行、不做反爬对抗。
 *
 * @module @coridis/tool-sitemap
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@coridis/tools'
import type {} from '@coridis/web'
import type {} from '@coridis/robots'

export const name = 'tool-sitemap'

export const inject = ['tools', 'web', 'robots']

export interface Config {
  /** 一次调用最多读取多少个站点地图文件（含子地图）。 */
  maxSitemaps?: number
  /** 返回的地址上限。 */
  maxUrls?: number
  /** 单次调用的总时间预算（ms）。 */
  timeBudgetMs?: number
  /** 是否对返回的每个地址做 robots 判定并过滤掉禁止项。 */
  respectRobots?: boolean
}

export const Config: z<Config> = z.object({
  maxSitemaps: z.number().step(1).min(1).default(10),
  maxUrls: z.number().step(1).min(1).default(200),
  timeBudgetMs: z.number().step(1).min(1_000).default(30_000),
  respectRobots: z.boolean().default(true),
})

/** 标签里的内容：去 CDATA 包装与 XML 实体转义。 */
function textOf(xml: string, tag: string): string | undefined {
  const matched = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(xml)
  if (!matched?.[1]) return undefined
  const raw = matched[1].trim()
  const unwrapped = raw.startsWith('<![CDATA[') && raw.endsWith(']]>')
    ? raw.slice(9, -3).trim()
    : raw
  return unwrapped
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

export function isIndex(xml: string): boolean {
  return /<sitemapindex\b/i.test(xml)
}

export function isUrlset(xml: string): boolean {
  return /<urlset\b/i.test(xml)
}

/** 从 `<urlset>` 抽 `<loc>`；从 `<sitemapindex>` 抽子地图的 `<loc>`。 */
export function extractLocs(xml: string, max: number): string[] {
  const tag = isIndex(xml) ? 'sitemap' : 'url'
  const blocks = xml.match(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>`, 'gi')) ?? []
  const locs: string[] = []
  for (const block of blocks) {
    const loc = textOf(block, 'loc')
    if (loc && !locs.includes(loc)) locs.push(loc)
    if (locs.length >= max) break
  }
  return locs
}

interface Args {
  url: string
  max_urls?: number
  path_prefix?: string
  /** 只保留地址里含该子串的条目；与 path_prefix 二选一。 */
  contains?: string
  include_disallowed?: boolean
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function normalize(url: string): string {
  try {
    const parsed = new URL(url)
    parsed.hash = ''
    return parsed.toString()
  } catch {
    return url
  }
}

const MAX_SITEMAP_BYTES = 8 * 1024 * 1024

export function apply(ctx: Context, config: Config): void {
  const maxSitemaps = config.maxSitemaps ?? 10
  const maxUrls = config.maxUrls ?? 200
  const timeBudgetMs = config.timeBudgetMs ?? 30_000
  const respectRobots = config.respectRobots !== false

  const fetchMap = async (
    url: string,
    signal: AbortSignal,
  ): Promise<Awaited<ReturnType<typeof ctx.web.fetch>>> => {
    const result = await ctx.web.fetch({ url }, signal)
    if (result.text.length > MAX_SITEMAP_BYTES) {
      throw new Error(`站点地图超过 ${MAX_SITEMAP_BYTES / 1024 / 1024} MB 上限：${url}`)
    }
    return result
  }

  ctx.effect(() =>
    ctx.tools.register(
      defineTool<Args, string>({
        name: 'discover_urls',
        description:
          '从站点的 robots.txt 与站点地图（sitemap.xml）发现公开页面地址，适合不知道目标页地址、或常规栏目里找不到详情页时先用它列出站点的公开入口。只读取站点主动公开的地址清单，不做站内爬行与越权扫描；返回前按 robots.txt 过滤掉禁止抓取的路径，并标出发现来源。支持 sitemapindex 子地图与 gzip 压缩的站点地图，结果受上限约束。拿到地址后用 web_fetch 或 crawl_pages 抽取内容。',
        parameters: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: '站点的任意地址或站点地图地址（例如 https://example.com/ 或 https://example.com/sitemap.xml）',
            },
            max_urls: { type: 'number', description: '返回地址上限，受工具上限约束' },
            path_prefix: { type: 'string', description: '只保留路径以该前缀开头的地址，例如 /news/' },
            contains: { type: 'string', description: '只保留地址中包含该子串的条目，例如 /article/ 或 .pdf' },
            include_disallowed: {
              type: 'boolean',
              description: '是否保留 robots 禁止的地址；默认 false，只返回允许抓取的公开地址',
            },
          },
          required: ['url'],
        },
        async execute(args, exec) {
          const requestedUrl = String(args.url)
          const limit = Math.max(1, Math.min(args.max_urls ?? maxUrls, maxUrls))
          const deadline = Date.now() + timeBudgetMs
          const signalOf = (): AbortSignal =>
            AbortSignal.any([exec.signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))])

          const origin = new URL(requestedUrl).origin
          const isSitemapUrl = /(?:^|\/)(?:sitemap|.*sitemap.*)\.xml(?:\.gz)?$/i.test(new URL(requestedUrl).pathname)
          const candidates: Array<{ sitemap: string; source: string }> = []
          const seenMaps = new Set<string>()
          const collected: Array<{ url: string; source: string }> = []
          const seenUrls = new Set<string>()
          const notes: string[] = []
          let mapsRead = 0

          const addMap = (value: string, source: string): void => {
            let normalized: string
            try {
              normalized = new URL(value, origin).toString()
            } catch {
              return
            }
            if (!normalized.startsWith('http://') && !normalized.startsWith('https://')) return
            if (seenMaps.has(normalized)) return
            seenMaps.add(normalized)
            candidates.push({ sitemap: normalized, source })
          }

          if (isSitemapUrl) {
            addMap(requestedUrl, '给定的站点地图地址')
            if (respectRobots) {
              // 显式给的 sitemap 地址也先看 robots，否则拒绝后的回执里没有原因
              const verdict = await ctx.robots.check(requestedUrl, signalOf())
              if (!verdict.allowed) {
                throw new Error(
                  `已跳过：robots.txt 不允许抓取该站点地图（${verdict.pattern ?? verdict.reason}）` +
                    `${verdict.robotsUrl ? `，来源 ${verdict.robotsUrl}` : ''}\n${requestedUrl}\n` +
                    '本工具不会绕过站点声明的访问限制；不要换该站的其他站点地图重试。',
                )
              }
            }
          } else {
            // 1) robots.txt 里的 Sitemap: 指令是站点主动声明的首选来源
            const declared = await ctx.robots.sitemaps(origin, signalOf())
            for (const item of declared.sitemaps) addMap(item, `robots.txt 声明（${declared.robotsUrl}）`)
            if (declared.sitemaps.length > 0) {
              notes.push(`robots.txt（${declared.robotsUrl}）声明了 ${declared.sitemaps.length} 个站点地图`)
            } else {
              // 2) 没有声明时退回常见约定地址，站点没有会得到 404，由下面跳过
              addMap(`${origin}/sitemap.xml`, '约定地址 /sitemap.xml')
            }
          }

          while (candidates.length > 0 && collected.length < limit * 2 && mapsRead < maxSitemaps) {
            if (Date.now() > deadline) {
              notes.push('超过时间预算，停止读取后续站点地图')
              break
            }
            const current = candidates.shift()!
            mapsRead += 1
            let response: Awaited<ReturnType<typeof ctx.web.fetch>>
            try {
              response = await fetchMap(current.sitemap, signalOf())
            } catch (error) {
              // 约定地址 404 很常见：记下跳过，最终没有结果时在回执里说明
              notes.push(`${current.sitemap} 读取失败（${error instanceof Error ? error.message : String(error)}）`)
              continue
            }
            if (response.finalUrl && response.finalUrl !== current.sitemap && respectRobots) {
              const landed = await ctx.robots.check(response.finalUrl, signalOf())
              if (!landed.allowed) {
                notes.push(`${current.sitemap} 重定向到 robots 拒绝的地址 ${response.finalUrl}，已跳过`)
                continue
              }
            }
            const text = response.text
            if (isIndex(text)) {
              for (const child of extractLocs(text, maxSitemaps - mapsRead)) {
                addMap(child, `子地图（来自 ${current.sitemap}）`)
              }
              notes.push(`${current.sitemap} 是站点地图索引，已展开 ${extractLocs(text, maxSitemaps).length} 个子地图`)
              continue
            }
            if (!isUrlset(text)) {
              notes.push(`${current.sitemap} 不是 sitemap XML 格式，已跳过`)
              continue
            }
            const locs = extractLocs(text, limit * 2)
            for (const loc of locs) {
              const candidate = normalize(loc)
              if (seenUrls.has(candidate)) continue
              if (hostOf(candidate) === '' || new URL(candidate).origin !== origin) continue
              if (args.path_prefix && !new URL(candidate).pathname.startsWith(args.path_prefix)) continue
              if (args.contains && !candidate.includes(args.contains)) continue
              seenUrls.add(candidate)
              collected.push({ url: candidate, source: current.sitemap })
            }
          }

          // robots 过滤放在收集之后逐条判定：站点地图本身常列出全站地址，其中可能含废弃或被禁路径
          const kept: Array<{ url: string; source: string }> = []
          const disallowed: string[] = []
          for (const item of collected) {
            if (!respectRobots || args.include_disallowed === true) {
              kept.push(item)
              continue
            }
            const verdict = await ctx.robots.check(item.url, signalOf())
            if (verdict.allowed) kept.push(item)
            else disallowed.push(`${item.url}（${verdict.pattern ?? verdict.reason}）`)
          }

          if (kept.length === 0) {
            return (
              `没有从站点地图中发现可抓取的地址：${requestedUrl}\n` +
              (notes.length > 0 ? `${notes.join('\n')}\n` : '') +
              (disallowed.length > 0 ? `站点地图里列出 ${disallowed.length} 个地址，但全部被 robots.txt 拒绝。\n` : '') +
              '可改用 web_search 找该站的公开栏目页或详情页。'
            )
          }

          const output = kept.slice(0, limit)
          const lines = [
            `从未禁用站点地图发现 ${kept.length} 个地址（来源：${origin}）：`,
            ...output.map((item) => `${item.url}\t${item.source}`),
            kept.length > output.length ? `[已截断，仅返回前 ${output.length} 条，上限 ${limit}]` : '',
            disallowed.length > 0 ? `已按 robots.txt 过滤 ${disallowed.length} 个禁止地址` : '',
            ...notes,
          ].filter(Boolean)
          return lines.join('\n')
        },
      }),
    ),
    'tool-sitemap:discover',
  )
}
