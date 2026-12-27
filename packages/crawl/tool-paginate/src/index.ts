/**
 * 面向模型的分页采集工具（消费 `ctx.web` / `ctx.html` / `ctx.robots`）。
 *
 * 一次调用抓多页并汇总成一张表，覆盖 PRD 的 FR-022（分页串联）、
 * FR-013（URL 去重）、FR-054（来源可追溯），并在每页请求前做 robots 判定。
 *
 * 只做「按确定的规则翻页」，不做站点发现、不做反爬对抗：
 * 拿不到下一页就停，被 robots 拒绝就停，绝不绕过访问控制。
 *
 * @module @coridis/tool-paginate
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@coridis/tools'
import type {} from '@coridis/web'
import type {} from '@coridis/html'
import type {} from '@coridis/robots'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** 长任务进度，供界面显示分页与行数。@mode emit */
    'task/progress'(progress: { done: number; total: number; rows?: number; label?: string }): void
  }
}

export const name = 'tool-paginate'

export const inject = ['tools', 'web', 'html', 'robots']

/** `@coridis/task-budget` 可选提供的服务形状；该插件不在时返回 undefined。 */
interface TaskBudgetLike {
  remaining(): number | undefined
  reserve?(): number | undefined
}

/** 一轮剩余预算低于该值时不再发起分页采集；再等下去只会撞上平台限时。 */
const ANSWER_RESERVE_MS = 20_000
const MIN_PAGINATE_MS = 5_000

export interface Config {
  /** 单次调用最多翻多少页。 */
  maxPages?: number
  /** 页间固定间隔（ms）；实际取它与 robots 的 Crawl-delay 中较大者。 */
  delayMs?: number
  /** 单次调用最多产出多少行。 */
  maxRows?: number
  /** 单次回执的字符上限；超出时丢掉尾部行并在汇总里说明。 */
  maxOutputChars?: number
  /** 单次调用的总时间预算（ms）；抓得慢的站点不该把整轮拖死。 */
  timeBudgetMs?: number
}

export const Config: z<Config> = z.object({
  maxPages: z.number().step(1).min(1).default(5),
  delayMs: z.number().step(1).min(0).default(0),
  maxRows: z.number().step(1).min(1).default(5_000),
  maxOutputChars: z.number().step(1).min(100).default(30_000),
  timeBudgetMs: z.number().step(1).min(1_000).default(30_000),
})

interface PageStrategy {
  mode?: string
  start?: number
  step?: number
  next_selector?: string
}

interface Args {
  url: string
  item_selector: string
  fields?: Record<string, string>
  page?: PageStrategy
  max_pages?: number
  delay_ms?: number
  provider?: string
  format?: string
  /** 由 plan_crawl 产出的计划；给了就强制执行它的白名单与上限。 */
  plan?: {
    allowedHosts?: string[]
    limits?: { maxPages?: number; maxRows?: number; timeBudgetMs?: number }
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new Error('coridis/tool-paginate: 已取消'))
    })
  })
}

/** 去掉锚点，避免同一页的不同 fragment 被当成两页。 */
function normalize(url: string): string {
  try {
    const parsed = new URL(url)
    parsed.hash = ''
    return parsed.toString()
  } catch {
    return url
  }
}

/** 主机是否落在计划白名单内（子域也算）。 */
function hostAllowed(host: string, allowed: readonly string[]): boolean {
  return allowed.some((item) => host === item || host.endsWith(`.${item}`))
}

/** 从 URL 取小写主机名；无法解析时为空串。 */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** 单个单元格的字符上限：一列超长文本（整段正文、一长串 class）不该吃掉整份回执。 */
const MAX_CELL = 400

/** 能产出 HTML 的抓取后端，按成本与快慢排序；抽取依赖标签，必须问它们。 */
const HTML_CAPABLE = ['http', 'chrome', 'firecrawl']

/**
 * 按字符预算裁剪表格：整行整行地留，不切半行。
 *
 * 行数上限挡不住「每行很长」的情况，而回执会整段进入下一轮请求的上下文。
 * 超预算时只返回前面的行，由调用方在汇总里说明，模型据此收窄字段或分批抓取。
 */
function fitRows(
  rows: readonly Record<string, string>[],
  columns: readonly string[],
  maxChars: number,
): { text: string; kept: number } {
  const cell = (value: string): string => {
    const flat = value.replace(/\t/g, ' ')
    return flat.length > MAX_CELL ? `${flat.slice(0, MAX_CELL)}…` : flat
  }
  const header = columns.join('\t')
  const lines = [header]
  let used = header.length
  for (const row of rows) {
    const line = columns.map((column) => cell(row[column] ?? '')).join('\t')
    if (used + line.length + 1 > maxChars) break
    lines.push(line)
    used += line.length + 1
  }
  return { text: lines.join('\n'), kept: lines.length - 1 }
}

export function apply(ctx: Context, config: Config): void {
  const maxPages = config.maxPages ?? 5
  const delayMs = config.delayMs ?? 0
  const maxRows = config.maxRows ?? 5_000
  const maxOutputChars = config.maxOutputChars ?? 30_000
  const timeBudgetMs = config.timeBudgetMs ?? 30_000

  /**
   * 分页抽取依赖 CSS 选择器，需要 HTML，而只回正文的后端给不了。
   *
   * 顺序按成本：直连（`http`）零成本且中文政府站多为服务端渲染，实测 73～733 ms；
   * Chrome 本机渲染不要钱、不限次，慢一些；Firecrawl 最快也最完整，但按次计费、
   * 有配额上限，积分耗尽后直接 402，因此排在最后。选择器试错时每轮都要重抓
   * 同一页，这个顺序能保证重试不烧配额。
   */
  const fetchPage = async (
    url: string,
    requested: string | undefined,
    signal: AbortSignal,
  ): Promise<Awaited<ReturnType<typeof ctx.web.fetch>>> => {
    if (requested) return await ctx.web.fetch({ url, provider: requested }, signal)
    const candidates = HTML_CAPABLE.map((id) => ctx.web.fetchProviders().find((item) => item.id === id))
      .filter((item): item is NonNullable<typeof item> => item !== undefined && item.available())
    let last: unknown
    for (const renderer of candidates) {
      try {
        // 抽取要的是标签，Firecrawl 默认回 Markdown，必须显式要 HTML
        return await ctx.web.fetch({ url, provider: renderer.id, format: 'html' }, signal)
      } catch (error) {
        // 取消要如实抛出；其余失败换下一个后端，别让单页失败中断整轮翻页
        if (signal.aborted) throw error
        last = error
      }
    }
    if (candidates.length > 0) throw last
    return await ctx.web.fetch({ url }, signal)
  }

  ctx.effect(() =>
    ctx.tools.register(
      defineTool<Args, string>({
        name: 'crawl_pages',
        description:
          '按分页规则连续抓取多页并汇总成一张表。优先用能产出 HTML 的抓取后端（HTTP 直连，零成本最快；直连拿不到 JS 内容时退到本机 Chrome，再退到 Firecrawl），因此可按 CSS 选择器抽取；都没有时退回默认抓取后端。选择器没猜中时回执会带上该页的结构骨架，直接按骨架改选择器重试即可，不必先用 web_fetch 探路。url 含 {page} 时按页码自增翻页，page.mode=next 时跟随下一页链接；只抓一页时给页面地址即可。每页先过 robots.txt，每行自动附带 _source_url、_fetched_at 与本次 robots 判定 _robots。表格回执有字符上限，超出只返回前面的行并在汇总里说明；要完整数据请用 format=json 再交给 export_rows。',
        parameters: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description:
                '起始 URL；mode=url 且要翻多页时必须包含 {page} 占位符，例如 https://x/list?page={page}；只抓一页（max_pages=1）时直接给页面地址即可',
            },
            item_selector: { type: 'string', description: '条目选择器，每命中一项产出一行' },
            fields: {
              type: 'object',
              description: '字段名到取值规则的映射（同 html_extract）',
              additionalProperties: { type: 'string' },
            },
            page: {
              type: 'object',
              description: '分页策略；省略时按 url 里的 {page} 自增',
              properties: {
                mode: { type: 'string', description: 'url（默认）或 next' },
                start: { type: 'number', description: '起始页码，默认 1' },
                step: { type: 'number', description: '页码步长，默认 1' },
                next_selector: { type: 'string', description: 'mode=next 时「下一页」元素的选择器' },
              },
            },
            max_pages: { type: 'number', description: '最多翻多少页，受工具上限约束' },
            delay_ms: { type: 'number', description: '页间间隔（ms），不会低于 robots 的 Crawl-delay' },
            provider: {
              type: 'string',
              description:
                '抓取后端；省略时优先 http（直连，零成本最快，返回 HTML 供 CSS 选择器抽取），不可用时依次退到 chrome、firecrawl，都没有才退回默认后端',
            },
            format: { type: 'string', description: 'tsv（默认）或 json' },
            plan: {
              type: 'object',
              description: 'plan_crawl 产出的计划；给出后强制校验域名白名单与各项上限',
              properties: {
                allowedHosts: { type: 'array', items: { type: 'string' } },
                limits: {
                  type: 'object',
                  properties: {
                    maxPages: { type: 'number' },
                    maxRows: { type: 'number' },
                    timeBudgetMs: { type: 'number' },
                  },
                },
              },
            },
          },
          required: ['url', 'item_selector'],
        },
        async execute(args, exec) {
          const startUrl = String(args.url)
          const mode = args.page?.mode === 'next' ? 'next' : 'url'
          const planHosts = (args.plan?.allowedHosts ?? []).map((host) => host.toLowerCase())
          const planLimits = args.plan?.limits ?? {}
          const limit = Math.max(
            1,
            Math.min(args.max_pages ?? maxPages, maxPages, planLimits.maxPages ?? Number.POSITIVE_INFINITY),
          )
          const rowCap = Math.max(1, Math.min(maxRows, planLimits.maxRows ?? Number.POSITIVE_INFINITY))
          const budget = ctx.get('taskBudget') as TaskBudgetLike | undefined
          const taskLeft = budget?.remaining()
          const reserve = budget?.reserve?.() ?? ANSWER_RESERVE_MS
          const timeCap = taskLeft === undefined ? timeBudgetMs : Math.min(timeBudgetMs, taskLeft - reserve)
          if (taskLeft !== undefined && timeCap < MIN_PAGINATE_MS) {
            return (
              `${startUrl}\n本轮剩余时间不足以完成分页采集，本次没有执行。` +
              '不要再调用工具，请立即用已经拿到的信息作答；先给出你要选的唯一答案（简短），' +
              '再补充依据与缺口，材料不足时也要在开头给出最佳猜测并标明不确定。'
            )
          }
          const deadline = Math.min(
            Date.now() + timeCap,
            planLimits.timeBudgetMs ? Date.now() + Math.max(1, planLimits.timeBudgetMs) : Number.POSITIVE_INFINITY,
          )
          const fields = args.fields ?? {}
          const start = args.page?.start ?? 1
          const step = args.page?.step ?? 1

          // 只要一页时不需要翻页规则：模型常拿它当「按选择器抽取一张表」用，
          // 为此报错再让它改写法只是白跑一轮
          const single = mode === 'url' && !startUrl.includes('{page}')
          if (single && limit > 1) {
            return 'mode=url 时 url 必须包含 {page} 占位符；若站点靠「下一页」链接翻页，请用 page.mode=next'
          }
          if (mode === 'next' && !args.page?.next_selector) {
            return 'mode=next 时必须提供 page.next_selector'
          }

          const seen = new Set<string>()
          const rows: Record<string, string>[] = []
          const log: string[] = []
          let current = startUrl
          let visited = 0
          let stopped = ''

          for (let index = 0; index < limit; index += 1) {
            const pageUrl =
              mode === 'url' ? startUrl.replace('{page}', String(start + index * step)) : current
            if (Date.now() > deadline) {
              stopped = `超过计划的时间预算，停止`
              break
            }

            if (planHosts.length > 0) {
              const pageHost = hostOf(pageUrl)
              if (!pageHost) {
                stopped = `第 ${index + 1} 页网址无法解析：${pageUrl}`
                break
              }
              if (!hostAllowed(pageHost, planHosts)) {
                stopped = `域名 ${pageHost} 不在计划白名单内，停止`
                break
              }
            }

            const key = normalize(pageUrl)
            if (seen.has(key)) {
              stopped = `第 ${index + 1} 页与已抓页面重复，停止`
              break
            }
            seen.add(key)

            // 单页也受总预算约束：站点迟迟不响应时，等它比跳过它更亏
            const remaining = Math.max(1, deadline - Date.now())
            const pageSignal = AbortSignal.any([exec.signal, AbortSignal.timeout(remaining)])

            const verdict = await ctx.robots.check(pageUrl, pageSignal)
            if (!verdict.allowed) {
              const rule = verdict.pattern ?? verdict.reason
              const source = verdict.robotsUrl ? ` · ${verdict.robotsUrl}` : ''
              stopped =
                `第 ${index + 1} 页被 robots 拒绝（命中规则 ${rule}${source}），停止。` +
                '该路径由站点声明为不可抓取，本工具不会绕过；可改抓 robots 允许的分类页或详情页'
              break
            }

            let page: Awaited<ReturnType<typeof ctx.web.fetch>>
            try {
              page = await fetchPage(pageUrl, args.provider, pageSignal)
            } catch (error) {
              // 显式指定的后端不可用是调用方的配置问题，要原样报出来；
              // 自动挑选后端时的失败才降级成「这一页没抓到」
              if (args.provider || exec.signal.aborted) throw error
              // 等待与抓取共用同一份预算：睡到额度耗尽后这一次抓取必然超时，
              // 报「抓取失败」会让人以为站点有问题，实际是预算用完了
              if (Date.now() >= deadline) {
                stopped = '超过计划的时间预算，停止'
                break
              }
              stopped =
                `第 ${index + 1} 页抓取失败（${error instanceof Error ? error.message : String(error)}），停止。` +
                '该页可能是慢页面或临时故障；已抓到的行仍然有效，可稍后补抓这一页'
              break
            }
            visited += 1

            // 重定向可以把请求引到白名单外的主机，甚至引到 robots 没有覆盖的路径。
            // 校验请求地址挡不住这种情况，拿到内容之前必须先看真实落点；落点越界时
            // 连这一页的正文都不用解析，直接停。
            const landedUrl = page.finalUrl
            if (landedUrl !== undefined && normalize(landedUrl) !== normalize(pageUrl)) {
              const landed = hostOf(landedUrl)
              if (planHosts.length > 0 && !hostAllowed(landed, planHosts)) {
                stopped = `第 ${index + 1} 页被重定向到 ${landed}，不在计划白名单内，停止`
                break
              }
              // robots 判定只覆盖了请求地址；落点的路径与主机都可能不同，再判一次
              const landedVerdict = await ctx.robots.check(landedUrl, pageSignal)
              if (!landedVerdict.allowed) {
                stopped =
                  `第 ${index + 1} 页被重定向到 ${landed}，robots.txt 拒绝该落点` +
                  `（命中规则 ${landedVerdict.pattern ?? landedVerdict.reason}），停止。` +
                  '本工具不会绕过站点声明的访问限制'
                break
              }
            }

            const result = await ctx.html.query({
              html: page.text,
              itemSelector: String(args.item_selector),
              fields,
            })

            // 每条记录带上本次请求的 robots 判定，满足 PRD 5.1.6 的来源可追溯：
            // 事后能证明这一页是在站点允许的前提下抓的
            for (const row of result.rows) {
              rows.push({
                ...row,
                _source_url: pageUrl,
                _fetched_at: new Date().toISOString(),
                _robots: verdict.reason,
              })
            }
            log.push(`第 ${index + 1} 页 ${result.total} 项`)
            ctx.emit('task/progress', {
              done: index + 1,
              total: limit,
              rows: rows.length,
              label: 'pages',
            })

            if (rows.length >= rowCap) {
              stopped = `达到行数上限 ${rowCap}，停止`
              break
            }
            if (result.total === 0) {
              stopped =
                `第 ${index + 1} 页没有命中条目，停止；item_selector 与渲染后的 DOM 不匹配。下面是该页的结构骨架，` +
                '按里面的 class / id 重新挑选择器：\n' +
                (await ctx.html.outline(page.text)).text
              break
            }
            // 条目命中但每个字段都空：多半是字段选择器指向了不存在的节点，
            // 与其让模型再猜几轮，不如把结构直接摆在眼前
            if (Object.keys(fields).length > 0 && result.rows.every((row) => Object.values(row).every((value) => !String(value).trim()))) {
              stopped =
                `第 ${index + 1} 页命中 ${result.total} 个条目，但字段全部为空，停止；` +
                'item_selector 选对了，字段规则与条目内部结构不匹配。下面是该页的结构骨架：\n' +
                (await ctx.html.outline(page.text)).text
              break
            }

            if (mode === 'next') {
              const found = await ctx.html.query({
                html: page.text,
                itemSelector: String(args.page?.next_selector),
                fields: { href: '@href' },
                limit: 1,
              })
              const href = found.rows[0]?.['href']
              if (!href) {
                stopped = '没有找到下一页链接，停止'
                break
              }
              current = normalize(new URL(href, pageUrl).toString())
            }

            const wait = Math.max(args.delay_ms ?? delayMs, verdict.crawlDelayMs ?? 0)
            // 站点声明的 Crawl-delay 可能长到十秒。睡满再回到循环顶部才发现超时，
            // 等于白等；把等待压进剩余预算里，并留下一点时间做收尾。
            const left = deadline - Date.now()
            if (wait > 0 && index < limit - 1) await sleep(Math.min(wait, Math.max(0, left)), exec.signal)
          }

          if (rows.length === 0) {
            return [`没有抓到数据`, ...log, stopped].filter(Boolean).join('\n')
          }

          const final = rows.slice(0, rowCap)
          const columns = Object.keys(final[0] ?? {})

          if ((args.format ?? 'tsv').toLowerCase() === 'json') {
            // JSON 是交给 export_rows 的机器格式，按字符裁剪会得到不合法的数据，
            // 因此按整行舍弃：留多少行就看序列化后是否还在预算内。
            let used = 2
            let kept = 0
            for (const row of final) {
              const size = JSON.stringify(row).length
              if (used + size + (kept > 0 ? 1 : 0) > maxOutputChars && kept > 0) break
              used += size + (kept > 0 ? 1 : 0)
              kept += 1
            }
            const keptRows = final.slice(0, kept)
            if (keptRows.length < final.length) {
              log.push(
                `回执超过 ${maxOutputChars} 字符，只返回前 ${keptRows.length} 行；` +
                  '需要完整数据时缩小 fields 或分批抓取',
              )
            }
            return JSON.stringify(keptRows)
          }

          const table = fitRows(final, columns, maxOutputChars)
          const summary = [`共访问 ${visited} 页，得到 ${final.length} 行`, ...log]
          if (stopped) summary.push(stopped)
          if (table.kept < final.length) {
            summary.push(
              `回执超过 ${maxOutputChars} 字符，只返回前 ${table.kept} 行；` +
                '需要完整数据时缩小 fields、改用更精确的 item_selector，或分批抓取',
            )
          }
          return `${summary.join('\n')}\n\n${table.text}`
        },
      }),
    ),
  'tool-paginate:crawl')
}
