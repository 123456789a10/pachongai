import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { WebError } from '@coridis/web'
import {
  SerperSearchApiProvider,
  SERPER_SEARCH_API_PROVIDER_ID,
} from '@coridis/web-search-serper'

const signal = new AbortController().signal
const realFetch = globalThis.fetch

after(() => {
  globalThis.fetch = realFetch
})

function provider(apiKey = 'sk-test'): SerperSearchApiProvider {
  return new SerperSearchApiProvider({
    apiKey,
    baseUrl: 'https://google.serper.dev',
    maxResults: 10,
    timeoutMs: 5_000,
    gl: 'cn',
    hl: 'zh-cn',
  })
}

interface Captured {
  readonly url: string
  readonly body: Record<string, unknown>
  readonly apiKey: string | null
}

function stubFetch(payload: unknown, status = 200): Captured[] {
  const captured: Captured[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (init?.signal?.aborted) throw init.signal.reason
    captured.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      apiKey: new Headers(init?.headers).get('x-api-key'),
    })
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  return captured
}

test('provider id 稳定，没 Key 时不可用', () => {
  assert.equal(provider().id, SERPER_SEARCH_API_PROVIDER_ID)
  assert.equal(provider().available(), true)
  assert.equal(provider('').available(), false)
})

test('请求体带检索词、条数与地区语言，organic 映射为来源', async () => {
  const captured = stubFetch({
    organic: [
      { title: 'A', link: 'https://a.test/1', snippet: 'a 摘要' },
      { title: 'B', link: 'https://b.test/2' },
      { title: '缺链接' },
      { link: 'https://c.test/3', snippet: 'c 摘要' },
    ],
  })

  const result = await provider().search({ query: 'cordis', maxResults: 5 }, signal)

  assert.deepEqual(captured[0]!.body, { q: 'cordis', num: 5, gl: 'cn', hl: 'zh-cn' })
  assert.equal(captured[0]!.url, 'https://google.serper.dev/search')
  assert.equal(captured[0]!.apiKey, 'sk-test')
  assert.deepEqual(result.sources, [
    { url: 'https://a.test/1', title: 'A', snippet: 'a 摘要' },
    { url: 'https://b.test/2', title: 'B' },
    { url: 'https://c.test/3', snippet: 'c 摘要' },
  ])
  assert.equal(result.truncated, false)
})

test('超出上限时截断并标记 truncated', async () => {
  stubFetch({
    organic: [
      { link: 'https://a.test/1' },
      { link: 'https://b.test/2' },
    ],
  })

  const result = await provider().search({ query: 'q', maxResults: 1 }, signal)

  assert.equal(result.sources.length, 1)
  assert.equal(result.truncated, true)
})

test('HTTP 错误归一到 WEB_PROVIDER_ERROR', async () => {
  stubFetch({ message: 'Unauthorized' }, 403)

  await assert.rejects(
    () => provider().search({ query: 'q' }, signal),
    (error: unknown) => {
      assert.ok(error instanceof WebError)
      assert.equal(error.code, 'WEB_PROVIDER_ERROR')
      assert.match(error.message, /Serper 403：Unauthorized/)
      return true
    },
  )
})
