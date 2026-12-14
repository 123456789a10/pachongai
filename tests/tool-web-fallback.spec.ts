import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@coridis/html'
import type { WebFetchProvider } from '@coridis/web'
import ToolsPlugin from '@coridis/tools'
import WebPlugin from '../packages/web/web/src/index.ts'
import RobotsPlugin from '../packages/web/robots/src/index.ts'
import CheerioParser from '../packages/html/html-cheerio/src/index.ts'
import { apply as applyWebTool, isBlockedPage, isEmptyPage } from '../packages/web/tool-web/src/index.ts'

const RICH = '<!doctype html><html><body><div>正文第一段 正文第二段 正文第三段</div></body></html>'

function ok(id: string, text: string): WebFetchProvider {
  return {
    id,
    available: () => true,
    fetch: async (request) => ({ url: request.url, status: 200, contentType: 'text/html', text }),
  }
}

function broken(id: string, message = 'DeepSeek Fetch API 404：failed to fetch URL'): WebFetchProvider {
  return {
    id,
    available: () => true,
    fetch: async () => {
      throw new Error(message)
    },
  }
}

interface Setup {
  register: (provider: WebFetchProvider) => void
  run: (url: string, extra?: Record<string, unknown>) => Promise<string>
  calls: string[]
}

/** 默认后端固定为 `statik`，其余后端注册在它之后。 */
async function setup(): Promise<Setup> {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'statik' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: false })

  const calls: string[] = []
  return {
    calls,
    register: (provider) => {
      ctx.web.registerFetchProvider({
        ...provider,
        fetch: async (request, signal) => {
          calls.push(provider.id)
          return provider.fetch(request, signal)
        },
      })
    },
    run: async (url, extra = {}) => {
      const outcome = await ctx.tools.execute([{ id: 'c1', name: 'web_fetch', arguments: { url, ...extra } }], {})
      return String(outcome[0]?.content ?? '')
    },
  }
}

test('默认后端报错时换下一个可用后端重抓', async () => {
  const { register, run, calls } = await setup()
  register(broken('statik'))
  register(ok('chrome', RICH))

  const content = await run('https://www.stats.gov.cn/sj/zxfb/')
  assert.deepEqual(calls, ['statik', 'chrome'])
  assert.match(content, /默认后端抓取失败，已改用 chrome 重抓/)
  assert.match(content, /正文第一段/)
})

test('默认后端报错且没有其他后端时如实抛出', async () => {
  const { register, run } = await setup()
  register(broken('statik'))

  const content = await run('https://example.com/')
  assert.match(content, /DeepSeek Fetch API 404/)
})

test('显式指定 provider 时失败不切换，尊重调用方选择', async () => {
  const { register, run, calls } = await setup()
  register(broken('statik'))
  register(ok('chrome', RICH))

  const content = await run('https://example.com/', { provider: 'statik' })
  assert.deepEqual(calls, ['statik'])
  assert.match(content, /DeepSeek Fetch API 404/)
})

test('换后端成功后不再重复做骨架升级', async () => {
  const { register, run, calls } = await setup()
  register(broken('statik'))
  register(ok('chrome', `<html><body><div>页脚</div></body></html>`))

  await run('https://example.com/')
  // 备用后端本身就是 chrome，内容再少也不再拿它重抓一遍
  assert.deepEqual(calls, ['statik', 'chrome'])
})

test('上游返回验证页时自动升级到 firecrawl 拿正文', async () => {
  const { register, run, calls } = await setup()
  register(ok('statik', '<html><body><h1>请稍候…</h1><p>whc.unesco.org 正在进行安全验证</p></body></html>'))
  register(ok('firecrawl', RICH))

  const content = await run('https://whc.unesco.org/en/list/')
  // 验证页「够长」也不算空壳，但必须升级；升级目标是 firecrawl 而不是 chrome
  assert.deepEqual(calls, ['statik', 'firecrawl'])
  assert.match(content, /已改用 firecrawl 重抓/)
  assert.match(content, /正文第一段/)
})

test('升级目标按成本顺序：firecrawl 缺席时才用 chrome', async () => {
  const { register, run, calls } = await setup()
  register(ok('statik', '<html><body><h1>请稍候…</h1></body></html>'))
  register(ok('chrome', RICH))

  const content = await run('https://whc.unesco.org/en/list/')
  assert.deepEqual(calls, ['statik', 'chrome'])
  assert.match(content, /正文第一段/)
})

test('拦截页面判为失败，不把验证提示当正文', async () => {
  const { register, run } = await setup()
  register(ok('statik', '<html><body><div>安全检测中</div></body></html>'))

  const content = await run('https://car.yiche.com/')
  assert.match(content, /抓取被站点拦截/)
  assert.match(content, /不会绕过/)
  assert.ok(!content.includes('HTTP 200'), content)
})

test('正文为空时说明原因并给出下一步', async () => {
  const { register, run } = await setup()
  register(ok('statik', '<html><body></body></html>'))

  const content = await run('https://www.dongchedi.com/sales')
  assert.match(content, /正文为空/)
  // 升级到 Chrome 已经自动做过，再让模型手动指定 chrome 是一次注定失败的重试
  assert.match(content, /重试同一地址通常仍是空白/)
})

test('拦截词只认正文开头，长页面正文里的「请登录」不算拦截', () => {
  assert.equal(isBlockedPage('安全检测中'), true)
  assert.equal(isBlockedPage('{"error":{"message":"您当前请求存在异常，暂时限制本次访问"}}'), true)
  assert.equal(isBlockedPage('登录 APP 扫码，二维码已失效'), true)
  const long = `${'正常正文内容'.repeat(80)}请先登录`
  assert.equal(isBlockedPage(long), false)
})

test('isEmptyPage 只把全空白当作空', () => {
  assert.equal(isEmptyPage(' \n\t '), true)
  assert.equal(isEmptyPage('一个字'), false)
})
