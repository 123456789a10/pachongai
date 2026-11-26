import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Tools from '@coridis/tools'
import Web, { type WebSearchProvider, type WebSearchSource } from '@coridis/web'
import * as ToolWebSearch from '@coridis/tool-web-search'

const signal = new AbortController().signal

function source(host: string, index: number, summary = false): WebSearchSource {
  return {
    url: `https://${host}.test/${index}`,
    title: `${host}-${index}`,
    ...(summary ? { snippet: `${host} 摘要 ${index}` } : {}),
  }
}

/** 三条不同主机、标题摘要齐全的结果，质量分为 1。 */
function rich(host: string): WebSearchSource[] {
  return [source(host, 1, true), source(`${host}b`, 2, true), source(`${host}c`, 3, true)]
}

function stub(
  id: string,
  sources: WebSearchSource[],
  calls?: string[],
): WebSearchProvider {
  return {
    id,
    available: () => true,
    async search() {
      calls?.push(id)
      return { sources, truncated: false }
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

async function setup(
  providers: WebSearchProvider[],
  config: Record<string, unknown> = {},
): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(Tools)
  await ctx.plugin(Web)
  for (const provider of providers) ctx.web.registerSearchProvider(provider)
  await ctx.plugin(ToolWebSearch as never, config as never)
  return ctx
}

test('多后端并行检索，按 URL 合并去重并标注失败后端', async () => {
  const ctx = await setup([
    stub('a', [source('a', 1), source('a', 2)]),
    stub('b', [source('a', 2), source('b', 1)]),
    failing('c'),
  ])

  const [result] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )

  const text = result!.content
  assert.equal(result!.isError, undefined)
  assert.match(text, /a-1/)
  assert.match(text, /b-1/)
  assert.equal(text.match(/a-2/g)?.length, 1)
  assert.match(text, /以下后端未返回结果/)
  assert.match(text, /c：q 检索失败（c down）/)
})

test('配置 backends 时只检索指定后端', async () => {
  const ctx = await setup(
    [stub('a', [source('a', 1)]), stub('b', [source('b', 1)])],
    { backends: ['b'] },
  )

  const [result] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )

  assert.match(result!.content, /b-1/)
  assert.doesNotMatch(result!.content, /a-1/)
})

test('所有后端都失败时工具报错', async () => {
  const ctx = await setup([failing('a'), failing('b')])

  const [result] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )

  assert.equal(result!.isError, true)
  assert.match(result!.content, /所有搜索后端都失败/)
})

test('首轮质量达标时不再询问后续后端', async () => {
  const calls: string[] = []
  const ctx = await setup([
    stub('a', rich('a'), calls),
    stub('b', rich('b'), calls),
  ])

  const [result] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )

  assert.deepEqual(calls, ['a'])
  assert.match(result!.content, /a-1/)
  assert.doesNotMatch(result!.content, /b-1/)
})

test('首轮质量不足时升级，并按表现调整下次优先级', async () => {
  const calls: string[] = []
  const ctx = await setup([
    stub('a', [], calls),
    stub('b', rich('b'), calls),
  ])

  const [first] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )
  assert.deepEqual(calls, ['a', 'b'])
  assert.match(first!.content, /b-1/)

  const [second] = await ctx.tools.execute(
    [{ id: 'c2', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )
  assert.deepEqual(calls, ['a', 'b', 'b'])
  assert.match(second!.content, /b-1/)
})

test('关闭质量优先时全部后端并发', async () => {
  const calls: string[] = []
  const ctx = await setup(
    [stub('a', rich('a'), calls), stub('b', rich('b'), calls)],
    { quality: false },
  )

  const [result] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )

  assert.deepEqual(calls.sort(), ['a', 'b'])
  assert.match(result!.content, /a-1/)
  assert.match(result!.content, /b-1/)
})
