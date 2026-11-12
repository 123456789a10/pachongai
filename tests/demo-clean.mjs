import { Context } from '@deepseek-ai/cordis'
import { readFile, stat } from 'node:fs/promises'
import Tools from '@coridis/tools'
import LocalFs from '@coridis/fs-local'
import Web from '@coridis/web'
import Html from '@coridis/html-cheerio'
import * as ChromePkg from '@coridis/web-render-chrome'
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
ToolExport.apply(ctx, {})

const page = await ctx.web.fetch({ url: TARGET, provider: 'chrome' }, AbortSignal.timeout(120_000))

const candidates = {
  '宽：.list-item': '.list-item',
  '窄：.list-item:has(.list-item-time)': '.list-item:has(.list-item-time)',
}

for (const [label, selector] of Object.entries(candidates)) {
  const result = await ctx.html.query({ html: page.text, itemSelector: selector, fields: FIELDS })
  const clean = result.rows.filter((row) => row['日期'] && row['标题'])
  console.log(`${label.padEnd(38)} 命中 ${String(result.total).padStart(3)}  有效 ${clean.length}`)
  if (selector.includes(':has')) {
    const [saved] = await ctx.tools.execute([
      { id: 'x1', name: 'export_rows', arguments: { rows: clean, path: 'news-clean.csv' } },
    ])
    console.log(`  → ${saved.content}`)
    const info = await stat(`${OUT_DIR}/news-clean.csv`)
    const csv = await readFile(`${OUT_DIR}/news-clean.csv`, 'utf8')
    console.log(`  → 文件 ${info.size} 字节，${csv.trimEnd().split('\n').length} 行（含表头）`)
    console.log('  → 前 3 条：')
    for (const line of csv.trimEnd().split('\n').slice(1, 4)) console.log(`      ${line}`)
  }
}
