import { Context } from '@deepseek-ai/cordis'
import { readFile, stat } from 'node:fs/promises'
import Tools from '@coridis/tools'
import LocalFs from '@coridis/fs-local'
import Web from '@coridis/web'
import Html from '@coridis/html-cheerio'
import Robots from '@coridis/robots'
import * as HttpPkg from '@coridis/web-fetch-http'
import * as Paginate from '@coridis/tool-paginate'
import * as ToolExport from '@coridis/tool-export'

const OUT_DIR = '/tmp/coridis-paginate'
const FIELDS = {
  栏目: '.dd_lm a',
  标题: '.dd_bt a',
  链接: '.dd_bt a@href',
  时间: '.dd_time',
}

const ctx = new Context()
await ctx.plugin(Tools)
await ctx.plugin(LocalFs, { cwd: OUT_DIR })
await ctx.plugin(Web, {})
HttpPkg.apply(ctx, {})
await ctx.plugin(Html, {})
await ctx.plugin(Robots, { userAgent: 'coridis-bot/0.1' })
Paginate.apply(ctx, {})
ToolExport.apply(ctx, {})

const started = Date.now()
const [crawled] = await ctx.tools.execute([
  {
    id: 'c1',
    name: 'crawl_pages',
    arguments: {
      url: 'https://www.chinanews.com.cn/scroll-news/news{page}.html',
      item_selector: 'li:has(.dd_bt)',
      fields: FIELDS,
      max_pages: 3,
      delay_ms: 800,
      format: 'json',
    },
  },
])
if (crawled.isError) throw new Error(crawled.content)

const rows = JSON.parse(crawled.content)
console.log(`翻页抓取：${rows.length} 行，${Date.now() - started}ms`)

const pages = new Set(rows.map((row) => row._source_url))
console.log(`覆盖页面：${pages.size} 个`)
for (const page of pages) console.log(`  ${page}`)

console.log('前 3 条：')
for (const row of rows.slice(0, 3)) {
  console.log(`  [${row.栏目}] ${String(row.标题).slice(0, 28)}  ${row.时间}`)
}

const [saved] = await ctx.tools.execute([
  { id: 'x1', name: 'export_rows', arguments: { rows, path: 'cn-news.csv' } },
])
console.log(`\n${saved.content}`)

const info = await stat(`${OUT_DIR}/cn-news.csv`)
const csv = await readFile(`${OUT_DIR}/cn-news.csv`, 'utf8')
console.log(`文件 ${info.size} 字节，${csv.trimEnd().split('\n').length} 行（含表头）`)
console.log('表头：', csv.split('\n')[0])
