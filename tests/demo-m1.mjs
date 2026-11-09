import { Context } from '@deepseek-ai/cordis'
import { readFile } from 'node:fs/promises'
import Tools from '@coridis/tools'
import LocalFs from '@coridis/fs-local'
import Web from '@coridis/web'
import Html from '@coridis/html-cheerio'
import * as ChromePkg from '@coridis/web-render-chrome'
import * as ToolHtml from '@coridis/tool-html'
import * as ToolExport from '@coridis/tool-export'

const TARGET = 'https://data.stats.gov.cn/dg/website/page.html#/pc/national/home'
const OUT_DIR = '/tmp/coridis-demo'
const FIELDS = { 标题: '.list-item-text', 日期: '.list-item-time' }

const ctx = new Context()
await ctx.plugin(Tools)
await ctx.plugin(LocalFs, { cwd: OUT_DIR })
await ctx.plugin(Web, {})
ChromePkg.apply(ctx, { userAgent: 'coridis-bot/0.1' })
await ctx.plugin(Html, {})
ToolHtml.apply(ctx, {})
ToolExport.apply(ctx, {})

const started = Date.now()
const page = await ctx.web.fetch({ url: TARGET }, AbortSignal.timeout(120_000))
console.log(`① 渲染   ${page.text.length} 字节  ${Date.now() - started}ms  ${page.contentType}`)

const [extracted] = await ctx.tools.execute([
  {
    id: 'e1',
    name: 'html_extract',
    arguments: { html: page.text, item_selector: '.list-item', fields: FIELDS, limit: 8, format: 'json' },
  },
])
if (extracted.isError) throw new Error(extracted.content)
const rows = JSON.parse(extracted.content)
console.log(`② 抽取   ${rows.length} 行`)
for (const row of rows.slice(0, 3)) console.log(`         ${row['日期']}  ${String(row['标题']).slice(0, 26)}`)

const [saved] = await ctx.tools.execute([
  { id: 'x1', name: 'export_rows', arguments: { rows, path: 'stats-news.csv', format: 'csv' } },
])
if (saved.isError) throw new Error(saved.content)
console.log(`③ 导出   ${saved.content}`)

const csv = await readFile(`${OUT_DIR}/stats-news.csv`, 'utf8')
console.log('④ 文件开头：')
console.log(csv.split('\n').slice(0, 3).join('\n'))
console.log(`\n总耗时 ${Date.now() - started}ms`)
