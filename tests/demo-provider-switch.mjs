import { Context } from '@deepseek-ai/cordis'
import { readFile } from 'node:fs/promises'
import Tools from '@coridis/tools'
import LocalFs from '@coridis/fs-local'
import Web from '@coridis/web'
import Html from '@coridis/html-cheerio'
import * as HttpPkg from '@coridis/web-fetch-http'
import * as ChromePkg from '@coridis/web-render-chrome'
import * as ToolHtml from '@coridis/tool-html'
import * as ToolExport from '@coridis/tool-export'

const TARGET = 'https://data.stats.gov.cn/dg/website/page.html#/pc/national/home'
const OUT_DIR = '/tmp/coridis-demo2'
const MARK = '国内生产总值'
const FIELDS = { 标题: '.list-item-text', 日期: '.list-item-time' }
const signal = AbortSignal.timeout(120_000)

// 一个进程里同时挂两个抓取后端，按请求切换
const ctx = new Context()
await ctx.plugin(Tools)
await ctx.plugin(LocalFs, { cwd: OUT_DIR })
await ctx.plugin(Web, { fetchProvider: 'http' })
HttpPkg.apply(ctx, {})
ChromePkg.apply(ctx, { userAgent: 'coridis-bot/0.1' })
await ctx.plugin(Html, {})
ToolHtml.apply(ctx, {})
ToolExport.apply(ctx, {})

async function fetchWith(label, request) {
  const started = Date.now()
  const result = await ctx.web.fetch(request, signal)
  const hits = result.text.split(MARK).length - 1
  console.log(
    `${label.padEnd(16)} ${String(result.text.length).padStart(6)} 字节  ×${hits}  ${Date.now() - started}ms`,
  )
  return result
}

// 默认后端（配置里是 http）
await fetchWith('默认 http', { url: TARGET })
// 同一 ctx 内按请求切到 chrome
const rendered = await fetchWith("provider:'chrome'", { url: TARGET, provider: 'chrome' })

// 继续用渲染结果抽取 + 导出
const [extracted] = await ctx.tools.execute([
  {
    id: 'e1',
    name: 'html_extract',
    arguments: { html: rendered.text, item_selector: '.list-item', fields: FIELDS, limit: 8, format: 'json' },
  },
])
const rows = JSON.parse(extracted.content)
const [saved] = await ctx.tools.execute([
  { id: 'x1', name: 'export_rows', arguments: { rows, path: 'news.csv' } },
])
console.log(`抽取 ${rows.length} 行 → ${saved.content}`)

const csv = await readFile(`${OUT_DIR}/news.csv`, 'utf8')
console.log('CSV 前两行：')
console.log(csv.split('\n').slice(0, 2).join('\n'))
