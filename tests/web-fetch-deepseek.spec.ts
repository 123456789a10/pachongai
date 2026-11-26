import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { WebError } from '@coridis/web'
import {
  DeepSeekFetchApiProvider,
  DEEPSEEK_FETCH_API_PROVIDER_ID,
} from '@coridis/web-fetch-deepseek'

const signal = new AbortController().signal
const realFetch = globalThis.fetch

after(() => {
  globalThis.fetch = realFetch
})

function provider(apiKey = 'sk-test'): DeepSeekFetchApiProvider {
  return new DeepSeekFetchApiProvider({
    apiKey,
    baseUrl: 'https://api.deepseek.com',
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
    // 与真实 fetch 一致：取消后的请求直接失败，不产生网络调用。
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
  assert.equal(provider().id, DEEPSEEK_FETCH_API_PROVIDER_ID)
  assert.equal(provider().available(), true)
  assert.equal(provider('').available(), false)
})

test('请求体只带 url，响应 content 映射为正文', async () => {
  const captured = stubFetch({ title: 'Example', content: '# 标题\n\n正文' })

  const result = await provider().fetch({ url: 'https://example.com/a' }, signal)

  assert.deepEqual(result, {
    url: 'https://example.com/a',
    status: 200,
    contentType: 'text/markdown; charset=utf-8',
    text: '# 标题\n\n正文',
  })
  assert.equal(captured[0]!.url, 'https://api.deepseek.com/v1/tools/fetch')
  assert.deepEqual(captured[0]!.body, { url: 'https://example.com/a' })
  assert.equal(captured[0]!.authorization, 'Bearer sk-test')
})

test('响应缺少 content 时报结构错误', async () => {
  for (const payload of [{}, { content: null }, null]) {
    stubFetch(payload)
    await assert.rejects(
      () => provider().fetch({ url: 'https://example.com' }, signal),
      (error: unknown) => {
        assert.ok(error instanceof WebError)
        assert.equal(error.code, 'WEB_PROVIDER_INVALID_RESPONSE')
        return true
      },
    )
  }
})

test('HTTP 错误归一为 WebError，429 标注可重试', async () => {
  const captured = stubFetch({ error: { message: 'rate limited' } }, 429)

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

test('调用方取消时不再请求', async () => {
  const captured = stubFetch({ content: 'x' })
  const controller = new AbortController()
  controller.abort()

  await assert.rejects(() => provider().fetch({ url: 'https://example.com' }, controller.signal))
  assert.equal(captured.length, 0)
})
