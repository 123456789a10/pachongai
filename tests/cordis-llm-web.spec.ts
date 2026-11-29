/**
 * Cordis 装配冒烟测试：web_search -> llm 请求。
 *
 * 第一个用例完全离线：用假的搜索 provider 和假的模型适配器，验证 Cordis 的
 * Service、inject、llm/stream 瀑布事件和生命周期。第二个用例在配置了
 * DEEPSEEK_API_KEY 时跑真实联调，否则跳过。
 *
 * ```sh
 * ./.local/bin/node --import tsx --test tests/cordis-llm-web.spec.ts
 * ./.local/bin/node --env-file=.env --import tsx --test tests/cordis-llm-web.spec.ts
 * ```
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context, Service } from '@deepseek-ai/cordis'
import LlmRuntime, { type LlmAdapter, type LlmRequest } from '@coridis/llm'
import WebRuntime, { type WebSearchProvider } from '@coridis/web'
import * as deepseek from '@coridis/llm-deepseek'
import * as webSearchDeepseek from '@coridis/web-search'

const MODEL = process.env.DEEPSEEK_MODEL ?? 'deepseek-flash'

/** 搜索 + 模型调用的最小消费者，只通过 ctx.web / ctx.llm 工作。 */
class ResearchService extends Service {
  static inject = ['web', 'llm']

  constructor(ctx: Context) {
    super(ctx, 'research')
  }

  async answer(
    query: string,
    provider: string,
    model: string,
    timeoutMs = 30_000,
  ): Promise<{ sources: number; text: string; request: LlmRequest }> {
    const signal = AbortSignal.timeout(timeoutMs)
    const search = await this.ctx.web.search({ query, maxResults: 2 }, signal)
    const sources = search.sources
      .map((source, index) => `${index + 1}. ${source.title ?? source.url} ${source.url}`)
      .join('\n')

    const request: LlmRequest = {
      provider,
      model,
      messages: [
        { role: 'system', content: '你是研究助手。只根据给定来源回答。' },
        { role: 'user', content: `问题：${query}\n来源：\n${sources}` },
      ],
    }

    let text = ''
    for await (const chunk of this.ctx.llm.stream(request, signal)) {
      if (chunk.type === 'text-delta') text += chunk.text
    }

    return { sources: search.sources.length, text, request }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    research: ResearchService
  }
}

test('Cordis 装配：web_search -> llm 请求（离线）', async () => {
  const captured: LlmRequest[] = []
  const observed: LlmRequest[] = []

  const fakeSearch: WebSearchProvider = {
    id: 'fake-search',
    available: () => true,
    async search() {
      return {
        sources: [
          { title: 'Cordis 文档', url: 'https://cordis.example/docs', summary: '插件框架' },
          { title: 'DeepSeek Harness', url: 'https://github.com/deepseek-ai/deepseek-harness' },
        ],
        truncated: false,
      }
    },
  }

  const fakeLlm: LlmAdapter = {
    provider: 'fake',
    async *stream(request) {
      captured.push(request)
      yield { type: 'text-delta', text: 'Cordis 是插件化框架。' }
      yield { type: 'usage', inputTokens: 20, outputTokens: 8 }
      yield { type: 'finish', reason: 'stop' }
    },
  }

  const ctx = new Context()
  await ctx.plugin(WebRuntime, { searchProvider: 'fake-search' })
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })
  ctx.web.registerSearchProvider(fakeSearch)
  ctx.llm.registerAdapter(fakeLlm)

  // llm/stream 是瀑布事件；监听器必须调用 next() 才委托给适配器。
  ctx.on('llm/stream', (request, _signal, next) => {
    observed.push(request)
    return next()
  })

  const fiber = await ctx.plugin(ResearchService)
  const result = await ctx.research.answer('Cordis 是什么', 'fake', 'fake-chat', 2_000)

  assert.deepEqual(ctx.llm.listAdapters(), ['fake'])
  assert.equal(result.sources, 2)
  assert.equal(result.text, 'Cordis 是插件化框架。')
  assert.equal(observed.length, 1, '瀑布中间件应观察一次模型调用')
  assert.equal(captured.length, 1, '适配器应被调用一次')
  assert.equal(captured[0]!.provider, 'fake')
  assert.match(captured[0]!.messages[1]!.content, /cordis\.example\/docs/)

  await fiber.dispose()
  assert.equal(ctx.research, undefined, 'dispose 后服务应注销')
})

test('适配器在首个帧前抛出网络错误时，异常信息包含 cause 链', async () => {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime, { defaultProvider: 'broken' })
  ctx.llm.registerAdapter({
    provider: 'broken',
    async *stream() {
      // 模拟 undici 在无响应时的抛出形态：外层只有「fetch failed」，
      // 真正原因放在 cause。
      const cause = new Error('getaddrinfo ENOTFOUND relay.example')
      throw new TypeError('fetch failed', { cause })
    },
  })

  const signal = new AbortController().signal
  await assert.rejects(
    async () => {
      for await (const _chunk of ctx.llm.stream(
        { provider: 'broken', model: 'm', messages: [] },
        signal,
      )) void _chunk
    },
    (error: Error) => {
      assert.match(error.message, /fetch failed: getaddrinfo ENOTFOUND relay\.example/)
      assert.equal((error.cause as Error | undefined)?.message, 'fetch failed')
      return true
    },
  )
})

test('取消导致的抛出不包装成故障', async () => {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime, { defaultProvider: 'hang' })
  const controller = new AbortController()
  ctx.llm.registerAdapter({
    provider: 'hang',
    async *stream(_request, signal) {
      await new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted by test')))
        void resolve
      })
      yield { type: 'finish', reason: 'stop' }
    },
  })

  const iterator = ctx.llm.stream({ provider: 'hang', model: 'm', messages: [] }, controller.signal)
  const reading = (async () => {
    for await (const _chunk of iterator) void _chunk
  })()
  controller.abort()
  await assert.rejects(reading, /aborted by test/)
})

const enabled = Boolean(process.env.DEEPSEEK_API_KEY)
test(
  '真实 DeepSeek：web_search -> llm 请求',
  { skip: enabled ? false : '未配置 DEEPSEEK_API_KEY', timeout: 120_000 },
  async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: 'deepseek-search-api' })
    await ctx.plugin(LlmRuntime, { defaultProvider: 'deepseek' })
    await ctx.plugin(webSearchDeepseek as never, {} as never)
    await ctx.plugin(deepseek as never, {} as never)

    const fiber = await ctx.plugin(ResearchService)
    const result = await ctx.research.answer(
      'Cordis TypeScript plugin framework',
      'deepseek',
      MODEL,
      120_000,
    )

    assert.ok(result.sources > 0, '搜索结果不应为空')
    assert.ok(result.text.length > 0, '模型回答不应为空')

    await fiber.dispose()
  },
)
