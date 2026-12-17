import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@coridis/html'
import type { WebFetchProvider } from '@coridis/web'
import ToolsPlugin from '@coridis/tools'
import WebPlugin from '../packages/web/web/src/index.ts'
import RobotsPlugin from '../packages/web/robots/src/index.ts'
import CheerioParser from '../packages/html/html-cheerio/src/index.ts'
import { apply as applyWebTool, contentChars, looksShell, substantiveLinks } from '../packages/web/tool-web/src/index.ts'

const RICH = { text: '<!doctype html><html><body><div>正文第一段 正文第二段</div></body></html>' }
const THIN = { text: '<!doctype html><html><body><div>页脚</div></body></html>' }

function provider(id: string, result: { text: string; contentType?: string }): WebFetchProvider {
  return {
    id,
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: result.contentType ?? 'text/html',
      text: result.text,
    }),
  }
}

interface Setup {
  register: (item: WebFetchProvider) => void
  run: (url: string, extra?: Record<string, unknown>) => Promise<string>
}

async function setup(options: { thinTextChars?: number } = {}): Promise<Setup> {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'statik' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: false, ...options })

  return {
    register: (item) => {
      ctx.web.registerFetchProvider(item)
    },
    run: async (url, extra = {}) => {
      const outcome = await ctx.tools.execute([{ id: 'c1', name: 'web_fetch', arguments: { url, ...extra } }], {})
      return String(outcome[0]?.content ?? '')
    },
  }
}

test('默认后端失败后按成本顺序换后端，先问 firecrawl 而不是注册表里的下一个', async () => {
  const { register, run } = await setup()
  // 注册顺序刻意模仿 web.yml：deepseek 紧跟在 http 后面
  register({ ...provider('statik', THIN), fetch: async () => { throw new Error('直连抓取失败：HTTP 403 Forbidden') } })
  let deepseekCalls = 0
  register({
    ...provider('deepseek-fetch-api', RICH),
    fetch: async (request) => {
      deepseekCalls += 1
      return { url: request.url, status: 200, contentType: 'text/markdown', text: RICH.text }
    },
  })
  register(provider('chrome', { ...RICH, contentType: 'text/html; rendered' }))
  register(provider('firecrawl', { ...RICH, contentType: 'text/markdown' }))

  const content = await run('https://whc.unesco.org/en/list/1714/')
  assert.match(content, /已改用 firecrawl 重抓/)
  assert.equal(deepseekCalls, 0, '该按升级顺序问 firecrawl，不该打到按次计费又拿不回渲染内容的 deepseek')
})

test('升级目标本身只拿到空壳时继续问下一个', async () => {
  const { register, run } = await setup()
  register({ ...provider('statik', THIN), fetch: async () => { throw new Error('直连抓取失败：HTTP 403 Forbidden') } })
  let firecrawlCalls = 0
  register({
    ...provider('firecrawl', THIN),
    fetch: async (request) => {
      firecrawlCalls += 1
      return { url: request.url, status: 200, contentType: 'text/markdown', text: THIN.text }
    },
  })
  register(provider('chrome', { ...RICH, contentType: 'text/html; rendered' }))

  const content = await run('https://whc.unesco.org/en/list/1714/')
  assert.match(content, /已改用 chrome 重抓/)
  assert.match(content, /正文第一段/)
  assert.equal(firecrawlCalls, 1)
})

test('失败过的后端不会在升级循环里被再问一遍', async () => {
  const { register, run } = await setup()
  let httpCalls = 0
  register({
    ...provider('statik', THIN),
    fetch: async () => {
      httpCalls += 1
      throw new Error('直连抓取失败：HTTP 403 Forbidden')
    },
  })
  register(provider('chrome', { ...RICH, contentType: 'text/html; rendered' }))

  await run('https://whc.unesco.org/en/list/1714/')
  assert.equal(httpCalls, 1)
})

test('同时有 chrome 与 firecrawl 时优先 firecrawl：验证页只有它过得去', async () => {
  const { register, run } = await setup()
  register(provider('statik', THIN))
  let chromeCalls = 0
  register({
    ...provider('chrome', { ...RICH, contentType: 'text/html; rendered' }),
    fetch: async (request) => {
      chromeCalls += 1
      return { url: request.url, status: 200, contentType: 'text/html; rendered', text: RICH.text }
    },
  })
  register(provider('firecrawl', { ...RICH, contentType: 'text/markdown' }))

  const content = await run('https://www.stats.gov.cn/sj/zxfb/')
  assert.match(content, /已改用 firecrawl 重抓/)
  assert.equal(chromeCalls, 0, 'Firecrawl 成功时不必再等 15 秒本机渲染')
})

test('firecrawl 抛错时才退到 chrome', async () => {
  const { register, run } = await setup()
  register(provider('statik', THIN))
  register({
    ...provider('firecrawl', RICH),
    fetch: async () => {
      throw new Error('Firecrawl 额度耗尽（HTTP 402）')
    },
  })
  register(provider('chrome', { ...RICH, contentType: 'text/html; rendered' }))

  const content = await run('https://www.stats.gov.cn/sj/zxfb/')
  assert.match(content, /已改用 chrome 重抓/)
  assert.match(content, /正文第一段/)
})

test('firecrawl 不可用时由 chrome 顶上', async () => {
  const { register, run } = await setup()
  register(provider('statik', THIN))
  register({
    ...provider('firecrawl', RICH),
    available: () => false,
  })
  register(provider('chrome', { ...RICH, contentType: 'text/html; rendered' }))

  const content = await run('https://www.stats.gov.cn/sj/zxfb/')
  assert.match(content, /已改用 chrome 重抓/)
})

test('静态抓取内容充足时不换后端', async () => {
  const { register, run } = await setup()
  let chromeCalls = 0
  register(provider('statik', { text: `<!doctype html><html><body><div>${'内容'.repeat(400)}</div></body></html>` }))
  register({
    ...provider('chrome', RICH),
    fetch: async (request) => {
      chromeCalls += 1
      return { url: request.url, status: 200, contentType: 'text/html; rendered', text: RICH.text }
    },
  })

  const content = await run('https://example.com/')
  assert.equal(chromeCalls, 0)
  assert.ok(!content.includes('已改用'), content.slice(0, 80))
})

test('显式指定 provider 时不做自动升级', async () => {
  const { register, run } = await setup()
  register(provider('statik', THIN))
  register(provider('chrome', RICH))

  const content = await run('https://example.com/', { provider: 'statik' })
  assert.ok(!content.includes('已改用'), content)
})

test('渲染结果并不更完整时保留静态结果', async () => {
  const { register, run } = await setup()
  register(provider('statik', { text: '<!doctype html><html><body><div>页脚版权信息</div></body></html>' }))
  register(provider('chrome', { text: '<!doctype html><html><body><div>空</div></body></html>' }))

  const content = await run('https://example.com/')
  assert.ok(!content.includes('已改用'), content)
  assert.match(content, /页脚版权信息/)
})

test('没有注册渲染后端时只返回静态结果', async () => {
  const { register, run } = await setup()
  register(provider('statik', THIN))

  const content = await run('https://example.com/')
  assert.ok(!content.includes('已改用'), content)
  assert.match(content, /页脚/)
})

test('thinTextChars=0 关闭自动升级', async () => {
  const { register, run } = await setup({ thinTextChars: 0 })
  register(provider('statik', THIN))
  register(provider('chrome', RICH))

  const content = await run('https://example.com/')
  assert.ok(!content.includes('已改用'), content)
})

test('默认后端本身就是 firecrawl 时，骨架重抓不再问它一遍', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'firecrawl' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: false })

  let firecrawlCalls = 0
  ctx.web.registerFetchProvider({
    id: 'firecrawl',
    available: () => true,
    fetch: async (request) => {
      firecrawlCalls += 1
      return { url: request.url, status: 200, contentType: 'text/markdown', text: THIN.text }
    },
  })
  ctx.web.registerFetchProvider(provider('chrome', { ...RICH, contentType: 'text/html; rendered' }))

  const outcome = await ctx.tools.execute([{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/' } }], {})
  const content = String(outcome[0]?.content ?? '')
  assert.match(content, /已改用 chrome 重抓/)
  assert.equal(firecrawlCalls, 1, '同一个后端不该被问第二遍')
})

test('contentChars 只数非空白字符', () => {
  assert.equal(contentChars('  \n\t '), 0)
  assert.equal(contentChars('ab cd\ne'), 5)
})

test('substantiveLinks 只数标签够长的链接', () => {
  const html = '<a href="/a">首页</a><a href="/b">2026年11月份居民消费价格同比上涨0.6%</a>'
  assert.equal(substantiveLinks(html), 1)
})

test('导航骨架判为空壳：正文不少但只有零星长链接', () => {
  // 中国政府网最新政策页的形态：491 字导航，49 个链接里 4 个够长
  const anchors = Array.from({ length: 45 }, (_, i) => `<a href="/n${i}">导航</a>`).join('')
  const titles = ['中华人民共和国国务院部门网站导航', '全国人民代表大会官方网站入口', '中国人民政治协商会议网站', '最高人民法院官方门户网站']
    .map((t) => `<a href="/t">${t}</a>`)
    .join('')
  const html = `<!doctype html><html><body>${anchors}${titles}</body></html>`

  assert.equal(substantiveLinks(html), 4)
  assert.equal(looksShell(html, '首页 简 繁 EN 登录 个人中心 退出 邮箱', 400), true)
})

test('服务端渲染的列表页不算空壳，即使正文偏短', () => {
  const titles = Array.from({ length: 12 }, (_, i) => `第 ${i} 条关于促进民营经济发展壮大的政策文件完整标题`)
  const html = `<!doctype html><html><body>${titles.map((t) => `<a href="/n">${t}</a>`).join('')}</body></html>`

  // 清洗后的正文包含全部链接文字，这正是「有内容」的证据
  assert.equal(looksShell(html, titles.join(' '), 400), false)
})

test('长链接稀少时放宽字数门槛，导航页即便四百多字也算空壳', () => {
  // 中国政府网最新政策页清洗后 430 字左右，单看字数会被当成真实内容
  const nav = Array.from({ length: 45 }, (_, i) => `<a href="/n${i}">导航</a>`).join('')
  const html = `<!doctype html><html><body>${nav}${'页眉页脚'.repeat(60)}</body></html>`

  assert.equal(looksShell(html, '页眉页脚'.repeat(60), 400), true)
})

test('正文充足时不论链接多少都不算空壳', () => {
  assert.equal(looksShell('<html><body><p>正文</p></body></html>', '正文'.repeat(400), 400), false)
})

test('直连只拿到 JS 空壳时升级到渲染后端', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'http' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: false })

  const nav = Array.from({ length: 20 }, (_, i) => `<a href="/n${i}">导航</a>`).join('')
  ctx.web.registerFetchProvider({
    id: 'http',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'text/html; charset=utf-8',
      text: `<!doctype html><html><body>${nav} 首页 登录 退出</body></html>`,
    }),
  })
  ctx.web.registerFetchProvider({
    id: 'firecrawl',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'text/markdown',
      text: `最新政策\n\n${'政策正文'.repeat(300)}`,
    }),
  })

  const outcome = await ctx.tools.execute([{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/' } }], {})
  const content = String(outcome[0]?.content ?? '')
  assert.match(content, /已改用 firecrawl 重抓/)
})

test('PDF 抽出的正文不再升级重抓，也不会在解析失败后换渲染后端', async () => {
  const { register, run } = await setup()
  register(provider('statik', { text: 'PDF 文字层全文', contentType: 'application/pdf' }))
  let firecrawlCalls = 0
  register({
    ...provider('firecrawl', RICH),
    fetch: async (request) => {
      firecrawlCalls += 1
      return { url: request.url, status: 200, contentType: 'text/markdown', text: RICH.text }
    },
  })

  const content = await run('https://x.test/report.pdf')
  assert.match(content, /PDF 文字层全文/)
  assert.equal(firecrawlCalls, 0)

  const failing = await setup()
  failing.register({
    ...provider('statik', THIN),
    fetch: async () => {
      throw new Error('该 PDF 没有可提取的文字层')
    },
  })
  let fallbackCalls = 0
  failing.register({
    ...provider('firecrawl', RICH),
    fetch: async (request) => {
      fallbackCalls += 1
      return { url: request.url, status: 200, contentType: 'text/markdown', text: RICH.text }
    },
  })
  const failed = await failing.run('https://x.test/scan.pdf')
  assert.match(failed, /没有可提取的文字层/)
  assert.equal(fallbackCalls, 0)
})

test('actions 交给 chrome 后端执行，交回展开后的正文', async () => {
  const { register, run } = await setup()
  let asked: unknown
  register({
    ...provider('chrome', { ...RICH, contentType: 'text/html; rendered' }),
    fetch: async (request) => {
      asked = request
      return {
        url: request.url,
        status: 200,
        contentType: 'text/html; rendered',
        text: '<html><body><div id="expanded">展开后的隐藏内容</div></body></html>',
      }
    },
  })

  const content = await run('https://example.com/list', {
    actions: [{ type: 'click', selector: 'button.more', times: 2, wait_ms: 300 }],
  })
  assert.match(content, /展开后的隐藏内容/)
  assert.match(content, /已用本机 Chrome 执行交互动作后抽取/)
  const request = asked as { provider?: string; format?: string; actions?: unknown[] }
  assert.equal(request.provider, 'chrome')
  assert.deepEqual(request.actions, [{ type: 'click', selector: 'button.more', times: 2, waitMs: 300 }])
})

test('actions 搭配非 chrome 后端时报错，不静默忽略', async () => {
  const { register, run } = await setup()
  let chromeCalls = 0
  register(provider('statik', THIN))
  register({
    ...provider('chrome', RICH),
    fetch: async (request) => {
      chromeCalls += 1
      return { url: request.url, status: 200, contentType: 'text/html; rendered', text: RICH.text }
    },
  })

  const content = await run('https://example.com/list', {
    provider: 'statik',
    actions: [{ type: 'click', selector: 'button.more' }],
  })
  assert.match(content, /只支持 provider=chrome/)
  assert.equal(chromeCalls, 0)
})

test('actions 的类型非法时报告可用类型', async () => {
  const { register, run } = await setup()
  register(provider('chrome', RICH))
  const content = await run('https://example.com/list', { actions: [{ type: 'hover' }] })
  assert.match(content, /不支持的交互动作：hover/)
  assert.match(content, /click、scroll、wait/)
})

test('带 actions 与不带 actions 的抓取结果分开记账，不会误判重复', async () => {
  let calls = 0
  const { register, run } = await setup()
  register({
    id: 'chrome',
    available: () => true,
    fetch: async (request) => {
      calls += 1
      return {
        url: request.url,
        status: 200,
        contentType: 'text/html; rendered',
        text: `<html><body><div>${'展开后的内容'.repeat(100)}</div></body></html>`,
      }
    },
  })

  const plain = await run('https://example.com/page')
  const expanded = await run('https://example.com/page', { actions: [{ type: 'scroll' }] })
  assert.match(plain, /展开后的内容/)
  assert.match(expanded, /展开后的内容/)
  assert.ok(!expanded.includes('本轮已抓过'))
  assert.equal(calls, 2)

  const again = await run('https://example.com/page', { actions: [{ type: 'scroll' }] })
  assert.match(again, /本轮已抓过/)
  assert.equal(calls, 2)
})
