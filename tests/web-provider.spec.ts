import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Web from '@coridis/web'

const signal = new AbortController().signal

function stub(id) {
  return {
    id,
    available: () => true,
    fetch: async (request) => ({ url: request.url, status: 200, text: `from-${id}` }),
    search: async () => ({ sources: [{ title: id, url: `https://${id}.test` }], truncated: false }),
  }
}

async function setup(defaultProvider) {
  const ctx = new Context()
  await ctx.plugin(Web, defaultProvider ? { fetchProvider: defaultProvider, searchProvider: defaultProvider } : {})
  ctx.web.registerFetchProvider(stub('a'))
  ctx.web.registerFetchProvider(stub('b'))
  return ctx
}

test('未指定 provider 时沿用全局配置', async () => {
  const ctx = await setup('a')
  const result = await ctx.web.fetch({ url: 'https://x.test' }, signal)
  assert.equal(result.text, 'from-a')
})

test('请求级 provider 覆盖全局配置', async () => {
  const ctx = await setup('a')
  const result = await ctx.web.fetch({ url: 'https://x.test', provider: 'b' }, signal)
  assert.equal(result.text, 'from-b')
})

test('请求级 provider 无效时报错而不是静默回退', async () => {
  const ctx = await setup('a')
  await assert.rejects(
    () => ctx.web.fetch({ url: 'https://x.test', provider: 'nope' }, signal),
    /provider 不存在|WEB_PROVIDER_CONFIGURED_MISSING/,
  )
})

test('全局未配置且只有一个可用时不报歧义', async () => {
  const ctx = new Context()
  await ctx.plugin(Web, {})
  ctx.web.registerFetchProvider(stub('solo'))
  const result = await ctx.web.fetch({ url: 'https://x.test' }, signal)
  assert.equal(result.text, 'from-solo')
})

test('全局未配置且有多个可用时报歧义', async () => {
  const ctx = await setup(undefined)
  await assert.rejects(
    () => ctx.web.fetch({ url: 'https://x.test' }, signal),
    /多个可用的 fetch provider|WEB_PROVIDER_AMBIGUOUS/,
  )
})

test('暴露配置的默认抓取后端，供工具层编排备用后端', async () => {
  const ctx = await setup('a')
  assert.equal(ctx.web.defaultFetchProvider(), 'a')
  assert.deepEqual(
    ctx.web.fetchProviders().map((provider) => provider.id),
    ['a', 'b'],
  )
})

test('未配置默认抓取后端时返回 undefined', async () => {
  const ctx = await setup(undefined)
  assert.equal(ctx.web.defaultFetchProvider(), undefined)
})
