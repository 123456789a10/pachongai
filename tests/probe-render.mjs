import { Context } from '@deepseek-ai/cordis'
import Web from '@coridis/web'
import * as HttpPkg from '@coridis/web-fetch-http'
import * as ChromePkg from '@coridis/web-render-chrome'

const TARGET = 'https://data.stats.gov.cn/dg/website/page.html#/pc/national/home'
const MARK = '国内生产总值'

async function probe(label, setup) {
  const ctx = new Context()
  await ctx.plugin(Web, {})
  setup(ctx)
  const started = Date.now()
  try {
    const result = await ctx.web.fetch({ url: TARGET }, AbortSignal.timeout(120_000))
    const hits = result.text.split(MARK).length - 1
    console.log(
      `${label.padEnd(11)} ${String(result.text.length).padStart(7)} 字节  「${MARK}」×${hits}  ${Date.now() - started}ms  ${result.contentType ?? ''}`,
    )
  } catch (error) {
    console.log(`${label.padEnd(11)} 失败：${error.message}  ${Date.now() - started}ms`)
  }
}

await probe('静态 http', (ctx) => {
  HttpPkg.apply(ctx, {})
})

await probe('渲染 chrome', (ctx) => {
  ChromePkg.apply(ctx, { userAgent: 'coridis-bot/0.1' })
})
