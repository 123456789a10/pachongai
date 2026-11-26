import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { WebError } from '@coridis/web'
import {
  TavilySearchApiProvider,
  TAVILY_SEARCH_API_PROVIDER_ID,
} from '@coridis/web-search-tavily'

const signal = new AbortController().signal
const realFetch = globalThis.fetch

after(() => {
  globalThis.fetch = realFetch
})

function provider(apiKey = 'tvly-test'): TavilySearchApiProvider {
  return new TavilySearchApiProvider({
    apiKey,
    baseUrl: 'https://api.tavily.com',
    maxResults: 10,
    timeoutMs: 5_000,
    searchDepth: 'basic',
    topic: 'general',
  })
}

interface Captured {
  readonly url: string
  readonly body: Record<string, unknown>
  readonly authorization: string | null
}

function stubFetch(payload: unknown, status = 200): Captured[] {
  const captured: Captured[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (init?.signal?.aborted) throw init.signal.reason
    captured.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      authorization: new Headers(init?.headers).get('authorization'),
    })
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  return captured
}

test('provider id 稳定，没 Key 时不可用', () => {
  assert.equal(provider().id, TAVILY_SEARCH_API_PROVIDER_ID)
  assert.equal(provider().available(), true)
  assert.equal(provider('').available(), false)
})

test('请求体带检索词、条数、深度与主题，results 映射为来源', async () => {
  const captured = stubFetch({
    answer: '综合答案',
    results: [
      { title: 'A', url: 'https://a.test/1', content: 'a 摘要', raw_content: 'a 正文' },
      { url: 'https://b.test/2', content: 'b 摘要' },
      { title: '缺链接', content: '忽略' },
    ],
  })

  const result = await provider().search({ query: 'cordis' }, signal)

  assert.deepEqual(captured[0]!.body, {
    query: 'cordis',
    max_results: 10,
    search_depth: 'basic',
    topic: 'general',
  })
  assert.equal(captured[0]!.url, 'https://api.tavily.com/search')
  assert.equal(captured[0]!.authorization, 'Bearer tvly-test')
  assert.equal(result.content, '综合答案')
  assert.deepEqual(result.sources, [
    { url: 'https://a.test/1', title: 'A', snippet: 'a 摘要' },
    { url: 'https://b.test/2', snippet: 'b 摘要' },
  ])
})

test('includeContent 时请求正文并映射 raw_content', async () => {
  const captured = stubFetch({
    results: [{ title: 'A', url: 'https://a.test/1', content: '摘要', raw_content: '完整正文' }],
  })

  const result = await provider().search({ query: 'q', includeContent: true }, signal)

  assert.equal(captured[0]!.body.include_raw_content, true)
  assert.equal(result.sources[0]!.content, '完整正文')
})

test('HTTP 错误读取 detail 并归一到 WEB_PROVIDER_ERROR', async () => {
  stubFetch({ detail: { error: 'Invalid API key' } }, 401)

  await assert.rejects(
    () => provider('').search({ query: 'q' }, signal),
    (error: unknown) => {
      assert.ok(error instanceof WebError)
      assert.equal(error.code, 'WEB_PROVIDER_ERROR')
      assert.match(error.message, /Tavily 401：Invalid API key/)
      return true
    },
  )
})
