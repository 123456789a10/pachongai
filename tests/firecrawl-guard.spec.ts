import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Web from '@coridis/web'
import { FirecrawlFetchProvider } from '../packages/web/web-fetch-firecrawl/src/provider.ts'

const signal = new AbortController().signal

function provider(overrides: { maxCalls?: number; apiKey?: string } = {}) {
  return new FirecrawlFetchProvider({
    apiKey: overrides.apiKey ?? 'test-key',
    baseUrl: 'https://firecrawl.test',
    timeoutMs: 1_000,
    maxCalls: overrides.maxCalls,
  })
}

test('没有 API key 时不可用', () => {
  assert.equal(provider({ apiKey: '' }).available(), false)
})

test('PDF 地址直接拒绝，不发起计费请求', async () => {
  let requested = false
  const original = globalThis.fetch
  globalThis.fetch = (async () => {
    requested = true
    return new Response('{}', { status: 200 })
  }) as typeof fetch

  try {
    await assert.rejects(
      () => provider().fetch({ url: 'https://x.test/report.pdf' }, signal),
      /按页计费/,
    )
    assert.equal(requested, false, 'PDF 不该打到 Firecrawl 接口')
  } finally {
    globalThis.fetch = original
  }
})

test('带查询串的 PDF 地址同样被拦下', async () => {
  await assert.rejects(
    () => provider().fetch({ url: 'https://x.test/get?id=7&name=report.PDF' }, signal),
    /按页计费/,
  )
})

test('达到 maxCalls 后不再可用', async () => {
  const item = provider({ maxCalls: 1 })
  assert.equal(item.available(), true)

  const original = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ data: { markdown: '正文' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch

  try {
    await item.fetch({ url: 'https://x.test/a' }, signal)
    assert.equal(item.available(), false, '用完配额后应退出选择')
  } finally {
    globalThis.fetch = original
  }
})

test('maxCalls=0 表示不限', async () => {
  const item = provider({ maxCalls: 0 })
  const original = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ data: { markdown: '正文' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch

  try {
    for (let index = 0; index < 5; index += 1) {
      await item.fetch({ url: `https://x.test/${index}` }, signal)
    }
    assert.equal(item.available(), true)
  } finally {
    globalThis.fetch = original
  }
})

test('额度耗尽（402）后退出选择，不再反复白等', async () => {
  const item = provider()
  let attempts = 0
  const original = globalThis.fetch
  globalThis.fetch = (async () => {
    attempts += 1
    return new Response(JSON.stringify({ error: 'Insufficient credits' }), {
      status: 402,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch

  try {
    const ctx = new Context()
    await ctx.plugin(Web, { fetchProvider: 'firecrawl' })
    ctx.web.registerFetchProvider(item)

    await assert.rejects(() => ctx.web.fetch({ url: 'https://x.test/a' }, signal), /Insufficient credits/)
    assert.equal(item.available(), false, '402 不会自愈，应记住并退出后端选择')

    // 接缝按 available() 选后端，第二次调用会在选择阶段就报不可用
    await assert.rejects(() => ctx.web.fetch({ url: 'https://x.test/b' }, signal), /不可用/)
    assert.equal(attempts, 1, '第二次不该再打到接口')
  } finally {
    globalThis.fetch = original
  }
})
