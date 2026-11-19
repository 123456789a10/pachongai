import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { WebError } from '@coridis/web'
import {
  DeepSeekSearchApiProvider,
  DEEPSEEK_SEARCH_API_PROVIDER_ID,
} from '@coridis/web-deepseek-api'

const signal = new AbortController().signal
const realFetch = globalThis.fetch

after(() => {
  globalThis.fetch = realFetch
})

function provider(apiKey = 'sk-test'): DeepSeekSearchApiProvider {
  return new DeepSeekSearchApiProvider({
    apiKey,
    baseUrl: 'https://api.deepseek.com',
    maxResults: 10,
    timeoutMs: 5_000,
    needContent: false,
    localization: '1.2.3.4',
  })
}

interface Captured {
  readonly url: string
  readonly body: Record<string, unknown>
}

/** 用固定响应替换全局 fetch；文件结束时由 after 钩子还原。 */
function stubFetch(payload: unknown, status = 200): Captured[] {
  const captured: Captured[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    captured.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    })
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  return captured
}

test('provider id 稳定', () => {
  assert.equal(provider().id, DEEPSEEK_SEARCH_API_PROVIDER_ID)
  assert.equal(provider().available(), true)
  assert.equal(provider('').available(), false)
})

test('请求体映射 query、count、ori_question 与 localization', async () => {
  const captured = stubFetch({ results: [] })
  await provider().search(
    {
      query: 'DeepSeek site:github.com',
      maxResults: 3,
      originalQuestion: '  对比   两个模型  ',
      localization: '10.0.0.1',
    },
    signal,
  )

  assert.equal(captured.length, 1)
  assert.equal(captured[0]!.url, 'https://api.deepseek.com/v1/tools/search')
  assert.deepEqual(captured[0]!.body, {
    query: 'DeepSeek site:github.com',
    count: 3,
    need_content: false,
    ori_question: '对比 两个模型',
    localization: '10.0.0.1',
  })
})

test('响应映射保留摘要、日期并跳过缺少 URL 的项', async () => {
  stubFetch({
    results: [
      {
        title: '标题',
        url: 'https://example.com/a',
        snippet: '短摘要',
        summary: '长摘要',
        content: '正文',
        date: '2026-06-01T00:00:00+00:00',
      },
      { title: '缺少链接', snippet: '应被跳过' },
      { title: '只剩链接', url: 'https://example.com/b', date: null },
    ],
  })

  const result = await provider().search({ query: 'q' }, signal)
  assert.equal(result.truncated, false)
  assert.deepEqual(result.sources, [
    {
      url: 'https://example.com/a',
      title: '标题',
      snippet: '短摘要',
      summary: '长摘要',
      content: '正文',
      publishedAt: '2026-06-01T00:00:00+00:00',
    },
    { url: 'https://example.com/b', title: '只剩链接' },
  ])
})

test('超过 maxResults 时截断并标记', async () => {
  stubFetch({
    results: Array.from({ length: 3 }, (_, index) => ({
      title: `标题 ${index}`,
      url: `https://example.com/${index}`,
    })),
  })
  const result = await provider().search({ query: 'q', maxResults: 2 }, signal)
  assert.equal(result.sources.length, 2)
  assert.equal(result.truncated, true)
})

test('HTTP 错误归一为 WebError，429 标注可重试', async () => {
  stubFetch({ error: { message: 'rate limited' } }, 429)
  await assert.rejects(
    () => provider().search({ query: 'q' }, signal),
    (error: unknown) => {
      assert.ok(error instanceof WebError)
      assert.equal(error.code, 'WEB_PROVIDER_ERROR')
      assert.match(error.message, /429/)
      assert.match(error.message, /可稍后重试/)
      return true
    },
  )
})

test('响应结构不合法时报 WEB_PROVIDER_INVALID_RESPONSE', async () => {
  stubFetch({ results: 'not-an-array' })
  await assert.rejects(
    () => provider().search({ query: 'q' }, signal),
    (error: unknown) => {
      assert.ok(error instanceof WebError)
      assert.equal(error.code, 'WEB_PROVIDER_INVALID_RESPONSE')
      return true
    },
  )
})

test('未配置 Key 时 search 拒绝调用', async () => {
  await assert.rejects(
    () => provider('').search({ query: 'q' }, signal),
    /未配置 DeepSeek API Key/,
  )
})
