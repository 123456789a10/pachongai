import { Context } from '@deepseek-ai/cordis'
import { readFile, stat } from 'node:fs/promises'
import Tools from '@coridis/tools'
import LocalFs from '@coridis/fs-local'
import Web from '@coridis/web'
import Html from '@coridis/html-cheerio'
import Robots from '@coridis/robots'
import * as HttpPkg from '@coridis/web-fetch-http'
import * as Paginate from '@coridis/tool-paginate'
import * as Planner from '@coridis/crawl-planner'
import * as ToolExport from '@coridis/tool-export'

const OUT_DIR = '/tmp/coridis-plan'
const TEXT =
  '帮我收集 https://www.chinanews.com.cn/scroll-news/news{page}.html 的滚动新闻，按栏目、标题、链接和时间整理成 CSV，3 页以内'

const ctx = new Context()
await ctx.plugin(Tools)
await ctx.plugin(LocalFs, { cwd: OUT_DIR })
await ctx.plugin(Web, {})
HttpPkg.apply(ctx, {})
await ctx.plugin(Html, {})
await ctx.plugin(Robots, { userAgent: 'coridis-bot/0.1' })
Planner.apply(ctx, {})
Paginate.apply(ctx, {})
ToolExport.apply(ctx, {})

// ① 出计划
const [planned] = await ctx.tools.execute([
  {
    id: 'p1',
    name: 'plan_crawl',
    arguments: {
      text: TEXT,
      start_url: 'https://www.chinanews.com.cn/scroll-news/news{page}.html',
      item_selector: 'li:has(.dd_bt)',
      fields: { 栏目: '.dd_lm a', 标题: '.dd_bt a', 链接: '.dd_bt a@href', 时间: '.dd_time' },
      page: { mode: 'url' },
    },
  },
])
const stage = JSON.parse(planned.content)
console.log('① 计划阶段：', stage.stage)
console.log('   目标：', stage.draft.goal)
console.log('   字段：', stage.draft.fields.join(' / '))
console.log('   格式：', stage.draft.formats.join(', '))
if (stage.issues?.length) console.log('   问题：', stage.issues.join('；'))
if (!stage.plan) {
  console.log(planned.content)
  process.exit(1)
}
console.log('   上限：', JSON.stringify(stage.plan.limits), '白名单：', stage.plan.allowedHosts.join(','))
console.log('   待确认：', stage.plan.confirmed === false ? '是（需人工确认后才执行）' : '否')

// ② 按计划执行
const started = Date.now()
const [crawled] = await ctx.tools.execute([
  {
    id: 'c1',
    name: 'crawl_pages',
    arguments: {
      url: stage.plan.startUrl,
      item_selector: stage.plan.itemSelector,
      fields: stage.plan.fields,
      page: stage.plan.page,
      delay_ms: 500,
      format: 'json',
      plan: { allowedHosts: stage.plan.allowedHosts, limits: stage.plan.limits },
    },
  },
])
if (crawled.isError) throw new Error(crawled.content)
const rows = JSON.parse(crawled.content)
console.log(`② 执行：${rows.length} 行，${Date.now() - started}ms`)

// ③ 导出
const [saved] = await ctx.tools.execute([
  { id: 'x1', name: 'export_rows', arguments: { rows, path: 'cn-news-plan.csv' } },
])
console.log('③ 导出：', saved.content)

const info = await stat(`${OUT_DIR}/cn-news-plan.csv`)
const csv = await readFile(`${OUT_DIR}/cn-news-plan.csv`, 'utf8')
console.log(`   文件 ${info.size} 字节，${csv.trimEnd().split('\n').length} 行（含表头）`)
console.log('   表头：', csv.split('\n')[0])
console.log('   示例：', csv.split('\n')[1]?.slice(0, 80))
