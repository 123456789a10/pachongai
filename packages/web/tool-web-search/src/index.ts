/**
 * 面向模型的 `web_search` 工具：把检索词并行发往多个搜索后端，合并去重后展示。
 *
 * 后端来自 `ctx.web` 的搜索 provider。单个组合失败只影响该次结果，失败信息随输出
 * 一起返回，不结束 turn；全部失败才抛错。
 *
 * @module @coridis/tool-web-search
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@coridis/fs'
import { defineTool } from '@coridis/tools'
import { Config, createSearchConfig, type SearchSettings } from './config.js'
import { resolveBackends } from './backends/index.js'
import { BackendMemory } from './memory.js'
import { searchWithPriority } from './parallel.js'
import { BackendRanker } from './ranking.js'
import type { SearchArgs } from './types.js'
import { formatSearchOutput } from './utils/format.js'
import { parseQueries } from './utils/query.js'

export const name = 'tool-web-search'

export const inject = ['tools', 'web']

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

  ctx.effect(
    () =>
      ctx.tools.register(
        defineTool<SearchArgs, string>({
          name: 'web_search',
          description:
            '检索网页，返回标题、链接与摘要。一次可传多个检索词，支持 site:、lang:、after: 等搜索语法。',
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
            const backends = resolveBackends(ctx.web.searchProviders(), settings.backends)
            const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(settings.timeoutMs)])
            const result = await searchWithPriority(
              queries,
              backends,
              {
                limit: settings.maxResults,
                threshold: settings.qualityThreshold,
                minBackends: settings.minBackends,
                ranker,
              },
              signal,
            )
            // 先落经验再判断全失败：失败的尝试同样应影响下次选择。
            if (memory) void memory.save()
            if (result.sources.length === 0 && result.failures.length > 0) {
              throw new Error(
                `所有搜索后端都失败：${[...new Set(result.failures.map((failure) => failure.backend))].join(', ')}`,
              )
            }
            return formatSearchOutput(result)
          },
        }),
      ),
    'tool-web-search:search',
  )
}

export type { SearchSettings }
