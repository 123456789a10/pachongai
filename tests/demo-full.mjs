import { Context } from '@deepseek-ai/cordis'
import { readFile, stat } from 'node:fs/promises'
import Tools from '@coridis/tools'
import LocalFs from '@coridis/fs-local'
import Web from '@coridis/web'
import Html from '@coridis/html-cheerio'
import * as ChromePkg from '@coridis/web-render-chrome'
import * as ToolHtml from '@coridis/tool-html'
import * as ToolExport from '@coridis/tool-export'

const TARGET = 'https://data.stats.gov.cn/dg/website/page.html#/pc/national/home'
const OUT_DIR = '/tmp/coridis-full'
const FIELDS = { 标题: '.list-item-text', 日期: '.list-item-time' }

const ctx = new Context()
await ctx.plugin(Tools)
await ctx.plugin(LocalFs, { cwd: OUT_DIR })
await ctx.plugin(Web, { fetchProvider: 'http' })
ChromePkg.apply(ctx, { userAgent: 'coridis-bot/0.1' })
await ctx.plugin(Html, {})
ToolHtml.apply(ctx, {})
ToolExport.apply(ctx, {})

const page = await ctx.web.fetch({ url: TARGET, provider: 'chrome' }, AbortSignal.timeout(120_000))
console.log(`渲染 ${page.text.length} 字节`)

// 不限条数，看看这页到底有多少
const result = await ctx.html.query({ html: page.text, itemSelector: '.list-item', fields: FIELDS })
console.log(`页面内 .list-item 命中 ${result.total} 项`)

// 看看有没有别的列表容器
for (const selector of ['.list-item', 'li', 'a', 'p']) {
  const hits = page.text.split(selector).length - 1
  console.log(`  选择器 ${selector.padEnd(12)} 出现 ${hits} 次`)
}

const [extracted] = await ctx.tools.execute([
  {
    id: 'e1',
    name: 'html_extract',
    arguments: { html: page.text, item_selector: '.list-item', fields: FIELDS, format: 'json' },
  },
])
const rows = JSON.parse(extracted.content)
const [saved] = await ctx.tools.execute([
  { id: 'x1', name: 'export_rows', arguments: { rows, path: 'all-news.csv' } },
])
console.log(`\n${saved.content}`)

const info = await stat(`${OUT_DIR}/all-news.csv`)
const csv = await readFile(`${OUT_DIR}/all-news.csv`, 'utf8')
console.log(`文件 ${info.size} 字节，${csv.trimEnd().split('\n').length} 行（含表头）`)
console.log('最后 2 行：')
console.log(csv.trimEnd().split('\n').slice(-2).join('\n'))

// 是否有"更多/下一页"入口
for (const keyword of ['查看更多', '更多', '下一页', 'page']) {
  console.log(`  关键词 ${keyword.padEnd(6)} 出现 ${page.text.split(keyword).length - 1} 次`)
}
