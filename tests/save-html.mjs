import { Context } from '@deepseek-ai/cordis'
import { writeFileSync } from 'node:fs'
import Web from '@coridis/web'
import * as ChromePkg from '@coridis/web-render-chrome'

const ctx = new Context()
await ctx.plugin(Web, {})
ChromePkg.apply(ctx, { userAgent: 'coridis-bot/0.1' })

const url = 'https://data.stats.gov.cn/dg/website/page.html#/pc/national/home'
const result = await ctx.web.fetch({ url }, AbortSignal.timeout(120_000))
writeFileSync('/tmp/stats.html', result.text, 'utf8')
console.log(`已保存 /tmp/stats.html，${result.text.length} 字节`)
