import { Context } from '@deepseek-ai/cordis'
import WebRuntime from '@coridis/web'
import * as deepseek from '@coridis/web-deepseek-api'

const ctx = new Context()
await ctx.plugin(WebRuntime, {})
await ctx.plugin(deepseek, {})

const started = Date.now()
const result = await ctx.web.search({ query: '湛江麻章 今天天气', maxResults: 3 }, new AbortController().signal)
console.log(`结果 ${result.sources.length} 条，耗时 ${Date.now() - started}ms\n`)
for (const [index, source] of result.sources.entries()) {
  console.log(`${index + 1}. ${source.title ?? source.url}`)
  console.log(`   ${source.url}`)
  console.log(`   ${(source.summary ?? '').slice(0, 80)}...`)
}
