import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@coridis/html'
import type { WebFetchProvider } from '@coridis/web'
import ToolsPlugin from '@coridis/tools'
import WebPlugin from '../packages/web/web/src/index.ts'
import RobotsPlugin from '../packages/web/robots/src/index.ts'
import CheerioParser from '../packages/html/html-cheerio/src/index.ts'
import { apply as applyWebTool, contentChars } from '../packages/web/tool-web/src/index.ts'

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

test('同时有 firecrawl 与 chrome 时优先 firecrawl：它更快，且不限流', async () => {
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
  assert.equal(chromeCalls, 0, 'firecrawl 成功时不该再起 Chrome 进程')
})

test('firecrawl 失败时退回 chrome，不是空手而归', async () => {
  const { register, run } = await setup()
  register(provider('statik', THIN))
  register({
    ...provider('firecrawl', RICH),
    fetch: async () => {
      throw new Error('Firecrawl 402：余额不足')
    },
  })
  register(provider('chrome', { ...RICH, contentType: 'text/html; rendered' }))

  const content = await run('https://www.stats.gov.cn/sj/zxfb/')
  assert.match(content, /已改用 chrome 重抓/)
  assert.match(content, /正文第一段/)
})

test('静态抓取只拿到骨架时自动换 chrome 重抓', async () => {
  const { register, run } = await setup()
  register(provider('statik', THIN))
  register(provider('chrome', { ...RICH, contentType: 'text/html; rendered' }))

  const content = await run('https://www.stats.gov.cn/sj/zxfb/')
  assert.match(content, /已改用 chrome 重抓/)
  assert.match(content, /正文第一段/)
  assert.match(content, /rendered/)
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
