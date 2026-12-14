/**
 * 需求解析与采集计划（`ctx.planner` 的能力以工具形式暴露）。
 *
 * 对应 PRD 的 FR-001（结构化任务草案）、FR-002（模糊项显式列出）、
 * FR-003（可读可改的计划）、FR-004（范围与上限约束）。
 *
 * 分工明确：
 * - 本包用确定性规则把需求文本拆成草案，**不需要模型参与**，因此可离线测试；
 * - 「哪个站点、哪个选择器」属于现场判断，由调用方（模型或人）提供，本包只做校验。
 *
 * 关键取舍：解析不确定的地方**不猜**，一律进入 `missing` 列表，由人补。
 *
 * @module @coridis/crawl-planner
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@coridis/tools'

export const name = 'crawl-planner'

export const inject = ['tools']

export interface Config {
  /** 单任务允许的最大记录数上限（防止计划本身写得过大）。 */
  hardMaxRecords?: number
  /** 单任务允许的最大页数上限。 */
  hardMaxPages?: number
  /** 默认时间预算（ms）。 */
  defaultTimeBudgetMs?: number
}

export const Config: z<Config> = z.object({
  hardMaxRecords: z.number().step(1).min(1).default(50_000),
  hardMaxPages: z.number().step(1).min(1).default(200),
  defaultTimeBudgetMs: z.number().step(1).min(1_000).default(30 * 60_000),
})

/** 解析出的任务草案。`missing` 非空时不得进入执行阶段（FR-002）。 */
export interface TaskDraft {
  goal: string
  fields: string[]
  formats: string[]
  timeRange?: { years?: number; from?: string; to?: string }
  limits: { maxRecords?: number; maxPages?: number; timeBudgetMs?: number }
  candidateHosts: string[]
  missing: string[]
}

export interface CrawlPlan {
  goal: string
  allowedHosts: string[]
  startUrl: string
  itemSelector: string
  fields: Record<string, string>
  page?: { mode: 'url' | 'next'; nextSelector?: string; start?: number; step?: number }
  limits: { maxPages: number; maxRows: number; timeBudgetMs: number }
  confirmed: boolean
}

const CN_DIGITS: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}

/**
 * 把「三」「十二」「35」「一百二十」这类记号统一成数字。
 *
 * 只处理需求里会出现的量级：个位、十位、百位，以及「百」开头的组合。
 * 再大的数（千、万）超出翻页与导出的实际范围，返回 undefined 让调用方当没写。
 */
export function toCount(token: string): number | undefined {
  const text = token.trim()
  if (/^\d+$/.test(text)) return Number(text)
  if (text === '十') return 10

  // 「一百二十」这类以「百」分段：前段是百位系数，后段按十位规则解
  const hundred = /^([一二两三四五六七八九])百(.*)$/.exec(text)
  if (hundred) {
    const rest = hundred[2] ?? ''
    const tail = rest === '' ? 0 : toCount(rest)
    return tail === undefined ? undefined : (CN_DIGITS[hundred[1]!]! * 100) + tail
  }

  if (text.startsWith('十')) return 10 + (CN_DIGITS[text[1] ?? ''] ?? 0)
  if (text.endsWith('十')) return (CN_DIGITS[text[0] ?? ''] ?? 0) * 10
  if (text.includes('十')) {
    const [head, tail] = text.split('十')
    return (CN_DIGITS[head ?? ''] ?? 0) * 10 + (CN_DIGITS[tail ?? ''] ?? 0)
  }
  return CN_DIGITS[text]
}

/** 从需求文本里抽出结构化草案。纯函数，便于离线测试。 */
export function parseRequirement(text: string): TaskDraft {
  const source = text.replace(/\s+/g, ' ').trim()
  const missing: string[] = []

  // ---- 目标：去掉客套与口语前缀，取第一个分句 ----
  const goal =
    (source
      .split(/[。；;，,]/)[0]
      ?.replace(/^(帮我|请|麻烦|我想要?|需要)/, '')
      .replace(/(整理成|输出为|导出为|保存为).*$/, '')
      .replace(/\s*https?:\/\/\S+\s*的?/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim() ?? '') || '(未识别出目标)'

  // ---- 字段：优先「读取 / 提取 A、B」，其次「按 A 和 B 整理」，再次「字段：...」----
  const fields: string[] = []
  const pushFields = (raw: string): void => {
    for (const piece of raw.split(/[、,，/]|和|与|及/)) {
      const value = piece.replace(/[等\s]/g, '').trim()
      if (value && value.length <= 12 && !fields.includes(value)) fields.push(value)
    }
  }
  const readPattern = source.match(/(?:读取|提取|包含字段|需要字段)[:：]?(?:[^。；，,\n]{0,10}?的)?([^。；，,\n]{2,60})/)
  // 「按价格区间分档的汇总表」里的「按 A 汇总」是产出形式，A 后面常挂「分档 / 分组 / 的」，
  // 去掉这些修饰词才剩下字段名
  const byPattern = source.match(/按([^。；，,\n]{2,40}?)(?:整理|汇总|输出|对齐)/)
  const grouped = byPattern?.[1]?.replace(/(分档|分组|分类|排序|去重)+的?$/, '').replace(/的$/, '')
  const fieldPattern = source.match(/字段[:：]([^。；，,\n]{2,60})/)
  const chosen = readPattern?.[1] ?? grouped ?? fieldPattern?.[1]
  if (chosen) pushFields(chosen)
  if (fields.length === 0) missing.push('fields')

  // ---- 输出格式 ----
  const formats: string[] = []
  if (/csv/i.test(source)) formats.push('csv')
  if (/json/i.test(source)) formats.push('json')
  if (/excel|表格|xlsx|报表/i.test(source) && !formats.includes('csv')) formats.push('csv')
  if (formats.length === 0) missing.push('output-format')

  // ---- 数量与时间上限 ----
  const limits: TaskDraft['limits'] = {}
  const records = source.match(/(\d+|[一二两三四五六七八九十百]+)\s*(条|行|个)/)
  if (records?.[1]) limits.maxRecords = toCount(records[1])
  const pages = source.match(/(\d+|[一二两三四五六七八九十百]+)\s*页/)
  if (pages?.[1]) limits.maxPages = toCount(pages[1])
  const minutes = source.match(/(\d+)\s*(分钟|min)/i)
  if (minutes?.[1]) limits.timeBudgetMs = Number(minutes[1]) * 60_000
  const hours = source.match(/(\d+)\s*(小时|h\b)/i)
  if (hours?.[1]) limits.timeBudgetMs = Number(hours[1]) * 3_600_000
  if (limits.maxRecords === undefined && limits.maxPages === undefined && limits.timeBudgetMs === undefined) {
    missing.push('limits')
  }

  // ---- 时间范围 ----
  let timeRange: TaskDraft['timeRange']
  const years = source.match(/近\s*(\d+|[一二两三四五六七八九十百]+)\s*年/)
  if (years?.[1]) timeRange = { years: toCount(years[1]) }
  const span = source.match(/(\d{4})\s*年?\s*[-~至到]\s*(\d{4})\s*年?/)
  if (span?.[1] && span[2]) timeRange = { from: span[1], to: span[2] }

  // ---- 候选域名：需求里写了网址就用，否则要求澄清 ----
  const candidateHosts: string[] = []
  for (const match of source.matchAll(/https?:\/\/([^/\s,，。]+)/g)) {
    const host = match[1]
    if (host && !candidateHosts.includes(host)) candidateHosts.push(host)
  }
  if (candidateHosts.length === 0) missing.push('target-hosts')

  return { goal, fields, formats, timeRange, limits, candidateHosts, missing }
}

export interface BuildPlanInput {
  draft: TaskDraft
  startUrl: string
  itemSelector: string
  fields: Record<string, string>
  page?: CrawlPlan['page']
  allowedHosts?: string[]
  limits?: Partial<CrawlPlan['limits']>
}

export interface PlanResult {
  ok: boolean
  plan?: CrawlPlan
  issues: string[]
}

/**
 * 把草案与现场信息合成可执行计划。
 * 任何一项不合规都返回 issues 而不是抛错——调用方要能把问题原样展示给人看。
 */
export function buildPlan(input: BuildPlanInput, config: Config): PlanResult {
  const issues: string[] = []
  const hardMaxRecords = config.hardMaxRecords ?? 50_000
  const hardMaxPages = config.hardMaxPages ?? 200
  const defaultBudget = config.defaultTimeBudgetMs ?? 30 * 60_000

  if (!input.startUrl) issues.push('缺少起始网址')
  if (!input.itemSelector) issues.push('缺少条目选择器')
  if (Object.keys(input.fields).length === 0) issues.push('缺少字段映射')

  let host = ''
  try {
    host = new URL(input.startUrl).hostname
  } catch {
    if (input.startUrl) issues.push(`起始网址无法解析：${input.startUrl}`)
  }

  // 白名单：显式给的优先，其次用草案里出现的域名；两者都没有就不允许执行
  const allowedHosts = (input.allowedHosts ?? input.draft.candidateHosts).map((item) => item.toLowerCase())
  if (allowedHosts.length === 0) {
    issues.push('缺少域名白名单：无法确认采集范围（FR-031）')
  } else if (host && !allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`))) {
    issues.push(`起始网址的域名 ${host} 不在白名单内`)
  }

  const maxPages = Math.min(
    input.limits?.maxPages ?? input.draft.limits.maxPages ?? 5,
    hardMaxPages,
  )
  const maxRows = Math.min(
    input.limits?.maxRows ?? input.draft.limits.maxRecords ?? 1_000,
    hardMaxRecords,
  )
  const timeBudgetMs = Math.min(
    input.limits?.timeBudgetMs ?? input.draft.limits.timeBudgetMs ?? defaultBudget,
    defaultBudget,
  )

  if (maxPages < 1) issues.push('页数上限必须大于 0')
  if (maxRows < 1) issues.push('记录数上限必须大于 0')

  // 草案里解析不出的项，若调用方已补齐就不算缺项；只有仍然悬空的才挡住执行（FR-002）
  const stillMissing: string[] = []
  if (Object.keys(input.fields).length === 0) stillMissing.push('fields')
  if (allowedHosts.length === 0) stillMissing.push('target-hosts')
  const hasLimit =
    input.limits?.maxPages !== undefined ||
    input.limits?.maxRows !== undefined ||
    input.limits?.timeBudgetMs !== undefined ||
    Object.keys(input.draft.limits).length > 0
  if (!hasLimit) stillMissing.push('limits')
  if (stillMissing.length > 0) {
    issues.push(`需求尚有未确认项：${stillMissing.join('、')}，补齐后才能执行`)
  }

  if (issues.length > 0) return { ok: false, issues }

  return {
    ok: true,
    issues: [],
    plan: {
      goal: input.draft.goal,
      allowedHosts,
      startUrl: input.startUrl,
      itemSelector: input.itemSelector,
      fields: input.fields,
      page: input.page,
      limits: { maxPages, maxRows, timeBudgetMs },
      confirmed: false,
    },
  }
}

interface PlanArgs {
  text: string
  start_url?: string
  item_selector?: string
  fields?: Record<string, string>
  page?: CrawlPlan['page']
  allowed_hosts?: string[]
  limits?: Partial<CrawlPlan['limits']>
}

export function apply(ctx: Context, config: Config): void {
  const runtime: Config = {
    hardMaxRecords: config.hardMaxRecords ?? 50_000,
    hardMaxPages: config.hardMaxPages ?? 200,
    defaultTimeBudgetMs: config.defaultTimeBudgetMs ?? 30 * 60_000,
  }

  ctx.effect(() =>
    ctx.tools.register(
      defineTool<PlanArgs, string>({
        name: 'plan_crawl',
        description:
          '把一句自然语言采集需求拆成结构化任务草案，并在信息齐全时给出可执行计划（含域名白名单与上限）。缺项会列在 missing/issues 里，必须补齐后才能执行。',
        parameters: {
          type: 'object',
          properties: {
            text: { type: 'string', description: '用户的原始需求，原样传入，不要改写' },
            start_url: { type: 'string', description: '起始网址；未确定时省略，工具会提示缺什么' },
            item_selector: { type: 'string', description: '条目选择器；未确定时省略' },
            fields: {
              type: 'object',
              description: '字段名到取值规则的映射',
              additionalProperties: { type: 'string' },
            },
            page: {
              type: 'object',
              description: '分页策略，与 crawl_pages 的 page 参数一致',
              properties: {
                mode: { type: 'string', description: 'url 或 next' },
                next_selector: { type: 'string' },
                start: { type: 'number' },
                step: { type: 'number' },
              },
            },
            allowed_hosts: {
              type: 'array',
              description: '域名白名单；省略时取需求文本里出现的网址域名',
              items: { type: 'string' },
            },
            limits: {
              type: 'object',
              description: '覆盖草案里的上限：maxPages / maxRows / timeBudgetMs',
              properties: {
                maxPages: { type: 'number' },
                maxRows: { type: 'number' },
                timeBudgetMs: { type: 'number' },
              },
            },
          },
          required: ['text'],
        },
        async execute(args) {
          const draft = parseRequirement(String(args.text ?? ''))

          const hasSite = Boolean(args.start_url && args.item_selector && args.fields)
          if (!hasSite) {
            return JSON.stringify(
              {
                stage: 'draft',
                draft,
                next: '草案已生成。请补齐 start_url、item_selector、fields 后再次调用，才会产出可执行的计划。',
              },
              null,
              2,
            )
          }

          const result = buildPlan(
            {
              draft,
              startUrl: String(args.start_url),
              itemSelector: String(args.item_selector),
              fields: args.fields ?? {},
              page: args.page,
              allowedHosts: args.allowed_hosts,
              limits: args.limits,
            },
            runtime,
          )

          return JSON.stringify(
            { stage: result.ok ? 'plan' : 'blocked', draft, plan: result.plan, issues: result.issues },
            null,
            2,
          )
        },
      }),
    ),
  'crawl-planner:plan')
}
