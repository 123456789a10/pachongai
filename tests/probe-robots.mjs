import { Context } from '@deepseek-ai/cordis'
import Robots from '@coridis/robots'

const ctx = new Context()
await ctx.plugin(Robots, { userAgent: 'coridis-bot/0.1' })

const targets = [
  'https://www.zhipin.com/web/geek/job?query=大数据&city=101010100',
  'https://www.zhipin.com/web/geek/job',
  'https://data.stats.gov.cn/dg/website/page.html',
  'https://www.weather.com.cn/weather/101230201.shtml',
]

for (const url of targets) {
  const started = Date.now()
  const verdict = await ctx.robots.check(url)
  const flag = verdict.allowed ? '允许' : '禁止'
  const extra = verdict.pattern ? ` 规则=${verdict.pattern}` : ''
  console.log(
    `${flag}  ${url}\n      原因=${verdict.reason}${extra} 缓存=${verdict.cached ? '是' : '否'} ${Date.now() - started}ms`,
  )
}
