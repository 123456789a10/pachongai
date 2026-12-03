import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Web, { WebError, type WebSearchProvider, type WebSearchSource } from '@coridis/web'
import Tools from '@coridis/tools'
import * as ToolWebSearch from '@coridis/tool-web-search'

const signal = new AbortController().signal

function source(id: string, index: number): WebSearchSource {
  return { url: `https://${id}.test/${index}`, title: `${id}-${index}` }
}

function stub(
  id: string,
  options: { available?: boolean; count?: number } = {},
): WebSearchProvider {
  return {
    id,
    available: () => options.available ?? true,
    async search() {
      return {
        sources: Array.from({ length: options.count ?? 1 }, (_, index) => source(id, index + 1)),
        truncated: false,
      }
    },
  }
}

function failing(id: string): WebSearchProvider {
  return {
    id,
    available: () => true,
    async search() {
      throw new Error(`${id} down`)
    },
  }
}

async function setup(config: Record<string, unknown> = {}): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(Web, config)
  return ctx
}

test('多个可用后端且未配置时报歧义', async () => {
  const ctx = await setup()
  ctx.web.registerSearchProvider(stub('a'))
  ctx.web.registerSearchProvider(stub('b'))

  await assert.rejects(
    () => ctx.web.search({ query: 'q' }, signal),
    (error: unknown) => {
      assert.ok(error instanceof WebError)
      assert.equal(error.code, 'WEB_PROVIDER_AMBIGUOUS')
      return true
    },
  )
})

test('配置的搜索后端优先，即使还有其他可用后端', async () => {
  const ctx = await setup({ searchProvider: 'b' })
  ctx.web.registerSearchProvider(stub('a'))
  ctx.web.registerSearchProvider(stub('b'))

  const result = await ctx.web.search({ query: 'q' }, signal)
  assert.equal(result.sources[0]!.title, 'b-1')
})

test('请求级 provider 覆盖配置', async () => {
  const ctx = await setup({ searchProvider: 'a' })
  ctx.web.registerSearchProvider(stub('a'))
  ctx.web.registerSearchProvider(stub('b'))

  const result = await ctx.web.search({ query: 'q', provider: 'b' }, signal)
  assert.equal(result.sources[0]!.title, 'b-1')
})

test('只有一个可用后端时自动选择', async () => {
  const ctx = await setup()
  ctx.web.registerSearchProvider(stub('a', { available: false }))
  ctx.web.registerSearchProvider(stub('b'))

  const result = await ctx.web.search({ query: 'q' }, signal)
  assert.equal(result.sources[0]!.title, 'b-1')
})

test('配置的后端不存在或不可用时报明确错误', async () => {
  const missing = await setup({ searchProvider: 'nope' })
  missing.web.registerSearchProvider(stub('a'))
  await assert.rejects(
    () => missing.web.search({ query: 'q' }, signal),
    (error: unknown) => {
      assert.ok(error instanceof WebError)
      assert.equal(error.code, 'WEB_PROVIDER_CONFIGURED_MISSING')
      return true
    },
  )

  const unavailable = await setup({ searchProvider: 'a' })
  unavailable.web.registerSearchProvider(stub('a', { available: false }))
  await assert.rejects(
    () => unavailable.web.search({ query: 'q' }, signal),
    (error: unknown) => {
      assert.ok(error instanceof WebError)
      assert.equal(error.code, 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE')
      return true
    },
  )
})

test('重复 id 注册失败', async () => {
  const ctx = await setup()
  ctx.web.registerSearchProvider(stub('a'))

  assert.throws(
    () => ctx.web.registerSearchProvider(stub('a')),
    (error: unknown) => {
      assert.ok(error instanceof WebError)
      assert.equal(error.code, 'WEB_DUPLICATE_PROVIDER')
      return true
    },
  )
})

test('dispose 后后端从选择中移除', async () => {
  const ctx = await setup()
  const disposeB = ctx.web.registerSearchProvider(stub('b'))
  ctx.web.registerSearchProvider(stub('a'))
  disposeB()

  const result = await ctx.web.search({ query: 'q' }, signal)
  assert.equal(result.sources[0]!.title, 'a-1')
})

test('maxResults 由接缝统一截断，provider 多返回也安全', async () => {
  const ctx = await setup({ searchProvider: 'a' })
  ctx.web.registerSearchProvider(stub('a', { count: 3 }))

  const result = await ctx.web.search({ query: 'q', maxResults: 2 }, signal)
  assert.equal(result.sources.length, 2)
  assert.equal(result.truncated, true)
})

test('主后端失败后自动切换到备用后端', async () => {
  const ctx = await setup({ searchProvider: 'a' })
  ctx.web.registerSearchProvider(failing('a'))
  ctx.web.registerSearchProvider(stub('b'))

  const result = await ctx.web.search({ query: 'q' }, signal)
  assert.equal(result.sources[0]!.title, 'b-1')
})

test('关闭 searchFallback 后不尝试备用后端', async () => {
  const ctx = await setup({ searchProvider: 'a', searchFallback: false })
  let bCalls = 0
  ctx.web.registerSearchProvider(failing('a'))
  ctx.web.registerSearchProvider({
    ...stub('b'),
    async search() {
      bCalls += 1
      return { sources: [source('b', 1)], truncated: false }
    },
  })

  await assert.rejects(() => ctx.web.search({ query: 'q' }, signal), /a down/)
  assert.equal(bCalls, 0)
})

test('所有候选都失败时抛 AggregateError 并列出后端', async () => {
  const ctx = await setup({ searchProvider: 'a' })
  ctx.web.registerSearchProvider(failing('a'))
  ctx.web.registerSearchProvider(failing('b'))

  await assert.rejects(
    () => ctx.web.search({ query: 'q' }, signal),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError)
      assert.match(error.message, /a, b/)
      assert.equal(error.errors.length, 2)
      return true
    },
  )
})

test('调用方取消时不切换后端', async () => {
  const ctx = await setup({ searchProvider: 'a' })
  const controller = new AbortController()
  let bCalls = 0
  ctx.web.registerSearchProvider(failing('a'))
  ctx.web.registerSearchProvider({
    ...stub('b'),
    async search() {
      bCalls += 1
      return { sources: [source('b', 1)], truncated: false }
    },
  })

  controller.abort()
  await assert.rejects(() => ctx.web.search({ query: 'q' }, controller.signal))
  assert.equal(bCalls, 0)
})

test('web_search 工具随配置切换搜索引擎', async () => {
  const ctx = await setup({ searchProvider: 'b' })
  ctx.web.registerSearchProvider(stub('a'))
  ctx.web.registerSearchProvider(stub('b'))
  await ctx.plugin(Tools)
  await ctx.plugin(ToolWebSearch as never, { backends: ['b'] } as never)

  const [result] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )
  assert.match(result!.content, /b-1/)
  assert.doesNotMatch(result!.content, /a-1/)
})

test('并发询问多个后端且都返回满额时，合并结果交替包含各后端的来源', async () => {
  const ctx = await setup()
  ctx.web.registerSearchProvider(stub('a', { count: 10 }))
  ctx.web.registerSearchProvider(stub('b', { count: 10 }))
  await ctx.plugin(Tools)
  await ctx.plugin(ToolWebSearch as never, { quality: false } as never)

  const [result] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )

  const text = result!.content
  assert.match(text, /a-1/)
  assert.match(text, /b-1/)
  assert.equal(text.match(/^- \[/gmu)?.length, 10)
})
