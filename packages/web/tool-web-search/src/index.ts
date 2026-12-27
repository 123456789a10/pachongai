/**
 * 面向模型的 `web_search` 工具：把检索词并行发往多个搜索后端，合并去重后展示。
 *
 * 后端来自 `ctx.web` 的搜索 provider。单个组合失败只影响该次结果，失败信息随输出
 * 一起返回，不结束 turn；全部失败才抛错。
 *
 * @module @coridis/tool-web-search
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@coridis/agent'
import type {} from '@coridis/fs'
import type {} from '@coridis/web'
import { defineTool } from '@coridis/tools'
import { Config, createSearchConfig, type SearchSettings } from './config.js'
import { resolveBackends } from './backends/index.js'
import { BackendMemory } from './memory.js'
import { searchWithPriority } from './parallel.js'
import { BackendRanker } from './ranking.js'
import type { SearchArgs } from './types.js'
import { formatSearchOutput } from './utils/format.js'
import { parseQueries, querySkeleton } from './utils/query.js'

export const name = 'tool-web-search'

export const inject = ['tools', 'web']

/** `@coridis/task-budget` 可选提供的服务形状；该插件不在时返回 undefined。 */
interface TaskBudgetLike {
  remaining(): number | undefined
  reserve?(): number | undefined
}

/** 一轮剩余预算低于该值时不再发起检索；再等下去只会撞上平台限时。 */
const ANSWER_RESERVE_MS = 20_000
const MIN_SEARCH_MS = 5_000

export { Config }
export type { Config as WebSearchConfig } from './config.js'

export async function apply(ctx: Context, config: Config): Promise<void> {
  const settings = createSearchConfig(config)
  // 排序器随插件实例存活，把跨调用的检索表现累计为后端优先级。
  const ranker = settings.quality
    ? new BackendRanker({ exploreEvery: settings.exploreEvery })
    : undefined

  // `fs` 是可选的：没有文件系统时仍能检索，只是经验不跨进程。
  let memory: BackendMemory | undefined
  if (ranker && settings.persist && settings.memoryPath) {
    const fs = ctx.get('fs')
    if (fs) memory = await BackendMemory.open(fs, settings.memoryPath, ranker)
  }

  // 本轮已经真正发出去的检索词。跨轮必须清空：追问里同一句话往往需要重搜一次。
  const asked = new Set<string>()
  // 已搜过检索词的骨架，用来拦住「只换数字」的试探。
  const probed = new Set<string>()
  // 本轮已确认被 robots 整站禁止抓取的主机，供来源列表标注。
  const disallowedHosts = new Set<string>()
  ctx.effect(
    () =>
      ctx.on('agent/status', (_agent, status) => {
        if (status === 'running') {
          asked.clear()
          probed.clear()
          disallowedHosts.clear()
        }
      }),
    'tool-web-search:asked',
  )
  ctx.effect(
    () =>
      ctx.on('web/site-disallowed', (host) => {
        disallowedHosts.add(host)
      }),
    'tool-web-search:disallowed',
  )

  ctx.effect(
    () =>
      ctx.tools.register(
        defineTool<SearchArgs, string>({
          name: 'web_search',
          description:
            '检索网页，返回标题、链接与摘要。一次可传多个检索词，支持 site:、lang:、after: 等搜索语法。' +
            '已经搜过的词本轮不会重复检索，只换数字的检索也会被拦下；拿到结果后直接看摘要或用 web_fetch 打开具体页面，' +
            '不要为了「再确认一下」换近义词重搜。来源里标了 robots 禁止抓取的站点无法读取正文，改用其他来源。',
          parameters: {
            type: 'object',
            properties: {
              queries: {
                type: 'array',
                items: { type: 'string' },
                minItems: 1,
                maxItems: settings.maxQueries,
                description: '一个或多个检索词',
              },
            },
            required: ['queries'],
          },
          async execute(args, exec) {
            const queries = parseQueries(args.queries, settings.maxQueries)
            // 同一检索词本轮只真搜一次：回执整段进入后续每步的请求，
            // 重复检索既花时间也花上下文，而结果与上次完全相同。
            const skipped = queries.filter((query) => asked.has(query))
            const unseen = queries.filter((query) => !asked.has(query))
            if (unseen.length === 0) {
              return (
                `以下检索词本轮已经搜过，结果见上文，不再重复检索：${queries.join('、')}\n` +
                '请直接使用已有的摘要；摘要不够就用 web_fetch 打开其中的链接，或换个更具体的方向。'
              )
            }
            // 只换数字的试探（`赵泠 回答 21,526` → `赵泠 回答 21,477`）与上次检索
            // 意图完全相同，搜索引擎不会因为数字变了就给出新答案，直接拒绝。
            const probes = unseen.filter((query) => probed.has(querySkeleton(query)))
            const fresh = unseen.filter((query) => !probed.has(querySkeleton(query)))
            if (fresh.length === 0) {
              return (
                `以下检索词与已搜过的检索只差数字，结果不会变，本次调用没有执行：${probes.join('、')}\n` +
                '不要再用相邻数字或近义词试探：用已经拿到的来源作答。' +
                '查不到确切值时，如实说明数据来源与时点的不确定，也给出一个带出处的结论。'
              )
            }
            // 总量上限：换数字、换近义词的试探绕过了整串去重，只能靠总闸拦住
            if (settings.maxQueriesPerTurn > 0 && asked.size >= settings.maxQueriesPerTurn) {
              return (
                `本轮检索次数已达上限（${settings.maxQueriesPerTurn} 次），本次调用没有执行。\n` +
                '不要再换关键词试探：用已经拿到的摘要作答。' +
                '查不到确切值时，如实说明数据来源与时点的不确定，也给出一个带出处的结论。'
              )
            }
            const backends = resolveBackends(ctx.web.searchProviders(), settings.backends)
            // 一个后端都不可用时别把它当「没有结果」：模型会换词再搜，
            // 而缺的是 Key，不是检索词
            if (backends.length === 0) {
              return (
                '没有可用的搜索后端（未配置任何可用后端的 Key）。\n' +
                '这不是检索词的问题，换词重搜不会成功。改用 web_fetch 打开已知的公开地址作答，' +
                '或直接说明无法检索的原因。'
              )
            }
            const budget = ctx.get('taskBudget') as TaskBudgetLike | undefined
            const taskLeft = budget?.remaining()
            const reserve = budget?.reserve?.() ?? ANSWER_RESERVE_MS
            const searchTimeout = taskLeft === undefined
              ? settings.timeoutMs
              : Math.min(settings.timeoutMs, taskLeft - reserve)
            if (taskLeft !== undefined && searchTimeout < MIN_SEARCH_MS) {
              return (
                '本轮剩余时间不足以完成检索，本次没有执行。' +
                '不要再调用工具，请立即用已经拿到的信息作答；先给出你要选的唯一答案（简短），' +
                '再补充依据与缺口，材料不足时也要在开头给出最佳猜测并标明不确定。'
              )
            }
            const deadline = AbortSignal.timeout(searchTimeout)
            const signal = AbortSignal.any([exec.signal, deadline])
            // 工具自己的超时只丢超时的那个后端，已经拿到的摘要照常交回；
            // 调用方取消（Ctrl-C、整轮预算）才整批作废。
            const result = await searchWithPriority(
              fresh,
              backends,
              { limit: settings.maxResults, ranker, cancel: exec.signal },
              signal,
            )
            // 超时后剩下的请求已经等不回来了；一个字都没拿到时才需要明说。
            // 这时不记账：回执让模型「换更短的检索词再试一次」，若把这次的词记成
            // 已搜过，它照做时会被告知「已经搜过」，只能空手作答。
            if (deadline.aborted && result.sources.length === 0) {
              return (
                `检索超时（${Math.round(searchTimeout / 1000)} 秒），本次没有拿到结果。\n` +
                '换更短的检索词再试一次，或直接用已有的信息作答；' +
                '如果同一个词反复超时，说明该后端此刻不通，改用 web_fetch 打开已知的公开页面。'
              )
            }
            for (const query of fresh) {
              asked.add(query)
              probed.add(querySkeleton(query))
            }
            // 先落经验再判断全失败：失败的尝试同样应影响下次选择。
            if (memory) void memory.save()
            if (result.sources.length === 0 && result.failures.length > 0) {
              throw new Error(
                `所有搜索后端都失败：${[...new Set(result.failures.map((failure) => failure.backend))].join(', ')}`,
              )
            }
            const output = formatSearchOutput(result, disallowedHosts)
            const notes: string[] = []
            if (skipped.length > 0) notes.push(`本轮已搜过、未重复检索：${skipped.join('、')}`)
            if (probes.length > 0) notes.push(`与已搜检索只差数字、未执行：${probes.join('、')}`)
            return notes.length === 0 ? output : `${output}\n\n（${notes.join('；')}）`
          },
        }),
      ),
    'tool-web-search:search',
  )
}

export type { SearchSettings }
