import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { WebError } from '@coridis/web'
import {
  FirecrawlFetchProvider,
  FIRECRAWL_FETCH_PROVIDER_ID,
} from '@coridis/web-fetch-firecrawl'

const signal = new AbortController().signal
const realFetch = globalThis.fetch

after(() => {
  globalThis.fetch = realFetch
})

function provider(apiKey = 'fc-test'): FirecrawlFetchProvider {
  return new FirecrawlFetchProvider({
    apiKey,
    baseUrl: 'https://api.firecrawl.dev',
    timeoutMs: 5_000,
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
    const headers = new Headers(init?.headers)
    captured.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      authorization: headers.get('authorization'),
    })
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  return captured
}

test('provider id 稳定，没 Key 时不可用', () => {
  assert.equal(provider().id, FIRECRAWL_FETCH_PROVIDER_ID)
  assert.equal(provider().available(), true)
  assert.equal(provider('').available(), false)
})

test('默认只要 Markdown 正文，并去掉主内容之外的导航与页脚', async () => {
  const captured = stubFetch({ success: true, data: { markdown: '# 标题\n\n正文' } })

  const result = await provider().fetch({ url: 'https://example.com/a' }, signal)

  assert.deepEqual(result, {
    url: 'https://example.com/a',
    status: 200,
    contentType: 'text/markdown; charset=utf-8',
    text: '# 标题\n\n正文',
  })
  assert.equal(captured[0]!.url, 'https://api.firecrawl.dev/v2/scrape')
  assert.deepEqual(captured[0]!.body, {
    url: 'https://example.com/a',
    formats: ['markdown'],
    onlyMainContent: true,
  })
  assert.equal(captured[0]!.authorization, 'Bearer fc-test')
})

test('要 HTML 时改要整页标签，供结构骨架使用', async () => {
  const captured = stubFetch({
    success: true,
    data: { html: '<html><body><div class="post">条目</div></body></html>' },
  })

  const result = await provider().fetch({ url: 'https://example.com/list', format: 'html' }, signal)

  assert.equal(result.contentType, 'text/html; charset=utf-8')
  assert.match(result.text, /<div class="post">/)
  assert.deepEqual(captured[0]!.body, {
    url: 'https://example.com/list',
    formats: ['html'],
    // 正文区之外的列表容器与分页要留着，否则画不出骨架
    onlyMainContent: false,
  })
})

test('响应缺少对应字段时报结构错误', async () => {
  for (const payload of [{}, { data: null }, { data: {} }, { data: { html: '<p>x</p>' } }]) {
    stubFetch(payload)
    await assert.rejects(
      () => provider().fetch({ url: 'https://example.com' }, signal),
      (error: unknown) => {
        assert.ok(error instanceof WebError)
        assert.equal(error.code, 'WEB_PROVIDER_INVALID_RESPONSE')
        assert.match(error.message, /data\.markdown/)
        return true
      },
    )
  }
})

test('HTTP 错误归一为 WebError，429 标注可重试', async () => {
  const captured = stubFetch({ error: 'rate limited' }, 429)

  await assert.rejects(
    () => provider().fetch({ url: 'https://example.com' }, signal),
    (error: unknown) => {
      assert.ok(error instanceof WebError)
      assert.equal(error.code, 'WEB_PROVIDER_ERROR')
      assert.match(error.message, /429/)
      assert.match(error.message, /rate limited/)
      assert.match(error.message, /可稍后重试/)
      return true
    },
  )
  assert.equal(captured.length, 1)
})

test('余额不足（402）不标注可重试', async () => {
  stubFetch({ error: 'insufficient credits' }, 402)
  await assert.rejects(
    () => provider().fetch({ url: 'https://example.com' }, signal),
    (error: unknown) => {
      assert.match(error.message, /402/)
      assert.doesNotMatch(error.message, /可稍后重试/)
      return true
    },
  )
})

test('调用方取消时不再请求', async () => {
  const captured = stubFetch({ data: { markdown: 'x' } })
  const controller = new AbortController()
  controller.abort()

  await assert.rejects(() => provider().fetch({ url: 'https://example.com' }, controller.signal))
  assert.equal(captured.length, 0)
})
