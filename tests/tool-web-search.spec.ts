import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Tools from '@coridis/tools'
import FsLocal from '@coridis/fs-local'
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

async function setupWithFs(
  providers: WebSearchProvider[],
  root: string,
  config: Record<string, unknown> = {},
): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(Tools)
  await ctx.plugin(Web)
  await ctx.plugin(FsLocal as never, { cwd: root } as never)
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

test('首轮并发询问前 minBackends 个后端，达标后不再追加', async () => {
  const calls: string[] = []
  const ctx = await setup([
    stub('a', rich('a'), calls),
    stub('b', rich('b'), calls),
    stub('c', rich('c'), calls),
  ])

  const [result] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )

  assert.deepEqual(calls.sort(), ['a', 'b'])
  assert.match(result!.content, /a-1/)
  assert.match(result!.content, /b-1/)
  assert.doesNotMatch(result!.content, /c-1/)
})

test('minBackends 为 1 时只问排在最前的后端', async () => {
  const calls: string[] = []
  const ctx = await setup(
    [stub('a', rich('a'), calls), stub('b', rich('b'), calls)],
    { minBackends: 1 },
  )

  await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )

  assert.deepEqual(calls, ['a'])
})

test('首轮质量不足时升级到其余后端，并按表现调整下次优先级', async () => {
  const calls: string[] = []
  const ctx = await setup(
    [
      stub('a', [], calls),
      stub('b', [], calls),
      stub('c', rich('c'), calls),
    ],
    { minBackends: 2 },
  )

  const [first] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )
  assert.deepEqual(calls.sort(), ['a', 'b', 'c'])
  assert.match(first!.content, /c-1/)

  const [second] = await ctx.tools.execute(
    [{ id: 'c2', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )
  // 质量分最好的 c 排到首位，与 a 并发询问；c 已达标，不再问 b
  assert.deepEqual(calls.slice(3).sort(), ['a', 'c'])
  assert.match(second!.content, /c-1/)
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

test('重启后按持久化的后端经验选择首个后端', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-search-memory-'))
  try {
    const firstCalls: string[] = []
    const first = await setupWithFs(
      [stub('a', [], firstCalls), stub('b', rich('b'), firstCalls)],
      root,
    )
    await first.tools.execute(
      [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
      { signal },
    )
    assert.deepEqual(firstCalls, ['a', 'b'])

    const file = join(root, '.dsh/memory/search-backends.json')
    let saved = false
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        const text = await readFile(file, 'utf8')
        saved = text.includes('"a"') && text.includes('"b"')
        if (saved) break
      } catch {
        // 写入排在工具结果之后，稍等再读。
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(saved, '后端经验应写入 .dsh')

    const secondCalls: string[] = []
    const second = await setupWithFs(
      [stub('a', [], secondCalls), stub('b', rich('b'), secondCalls)],
      root,
    )
    await second.tools.execute(
      [{ id: 'c2', name: 'web_search', arguments: { queries: ['q'] } }],
      { signal },
    )
    assert.deepEqual(secondCalls.sort(), ['a', 'b'])
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})
