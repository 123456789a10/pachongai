import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Web from '@coridis/web'

const signal = new AbortController().signal

function stub(id: string, calls: string[]): unknown {
  return {
    id,
    available: () => true,
    fetch: async (request: { url: string }) => {
      calls.push(`${id}:${request.url}`)
      return { url: request.url, status: 200, text: `from-${id}` }
    },
  }
}

async function setup(calls: string[], config: Record<string, unknown> = {}) {
  const ctx = new Context()
  await ctx.plugin(Web, { fetchProvider: 'a', ...config })
  ctx.web.registerFetchProvider(stub('a', calls) as never)
  return ctx
}

test('同一 URL 只抓一次，重复调用命中缓存', async () => {
  const calls: string[] = []
  const ctx = await setup(calls)

  const first = await ctx.web.fetch({ url: 'https://x.test/page' }, signal)
  const second = await ctx.web.fetch({ url: 'https://x.test/page' }, signal)

  assert.equal(second.text, first.text)
  assert.deepEqual(calls, ['a:https://x.test/page'], '第二次不该再请求后端')
})

test('不同格式分别缓存，text 与 html 不互相污染', async () => {
  const calls: string[] = []
  const ctx = await setup(calls)

  await ctx.web.fetch({ url: 'https://x.test/page' }, signal)
  await ctx.web.fetch({ url: 'https://x.test/page', format: 'html' }, signal)

  assert.deepEqual(calls, ['a:https://x.test/page', 'a:https://x.test/page'])
})

test('不同后端不共用缓存', async () => {
  const calls: string[] = []
  const ctx = await setup(calls)
  ctx.web.registerFetchProvider(stub('b', calls) as never)

  await ctx.web.fetch({ url: 'https://x.test/page' }, signal)
  await ctx.web.fetch({ url: 'https://x.test/page', provider: 'b' }, signal)

  assert.deepEqual(calls, ['a:https://x.test/page', 'b:https://x.test/page'])
})

test('fetchCacheSize=0 关闭缓存', async () => {
  const calls: string[] = []
  const ctx = await setup(calls, { fetchCacheSize: 0 })

  await ctx.web.fetch({ url: 'https://x.test/page' }, signal)
  await ctx.web.fetch({ url: 'https://x.test/page' }, signal)

  assert.deepEqual(calls, ['a:https://x.test/page', 'a:https://x.test/page'])
})

test('超出容量时淘汰最久未用的条目', async () => {
  const calls: string[] = []
  const ctx = await setup(calls, { fetchCacheSize: 2 })

  await ctx.web.fetch({ url: 'https://x.test/1' }, signal)
  await ctx.web.fetch({ url: 'https://x.test/2' }, signal)
  // 命中 1，使 2 变成最久未用
  await ctx.web.fetch({ url: 'https://x.test/1' }, signal)
  await ctx.web.fetch({ url: 'https://x.test/3' }, signal)
  // 2 已被淘汰，1 与 3 仍在
  await ctx.web.fetch({ url: 'https://x.test/1' }, signal)
  await ctx.web.fetch({ url: 'https://x.test/2' }, signal)

  assert.deepEqual(calls, [
    'a:https://x.test/1',
    'a:https://x.test/2',
    'a:https://x.test/3',
    'a:https://x.test/2',
  ])
})

test('后端抛错时不写入缓存，下次仍会重试', async () => {
  const ctx = new Context()
  await ctx.plugin(Web, { fetchProvider: 'flaky' })
  let attempts = 0
  ctx.web.registerFetchProvider({
    id: 'flaky',
    available: () => true,
    fetch: async (request: { url: string }) => {
      attempts += 1
      if (attempts === 1) throw new Error('临时故障')
      return { url: request.url, status: 200, text: 'ok' }
    },
  } as never)

  await assert.rejects(() => ctx.web.fetch({ url: 'https://x.test/p' }, signal), /临时故障/)
  const result = await ctx.web.fetch({ url: 'https://x.test/p' }, signal)
  assert.equal(result.text, 'ok')
  assert.equal(attempts, 2)
})
