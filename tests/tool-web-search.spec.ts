import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

function failing(id: string, calls?: string[]): WebSearchProvider {
  return {
    id,
    available: () => true,
    async search() {
      calls?.push(id)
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

test('暖机期一次问齐全部后端，拿到结果后收敛为只问一个', async () => {
  const calls: string[] = []
  const ctx = await setup([
    stub('a', [source('a', 1), source('a', 2)], calls),
    stub('b', [source('a', 2), source('b', 1)], calls),
    stub('c', [source('c', 1)], calls),
  ])

  const [first] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )
  // 首次没有经验，三个后端各问一次
  assert.deepEqual(calls.sort(), ['a', 'b', 'c'])
  assert.match(first!.content, /a-1/)
  assert.match(first!.content, /c-1/)

  calls.length = 0
  const [second] = await ctx.tools.execute(
    [{ id: 'c2', name: 'web_search', arguments: { queries: ['q2'] } }],
    { signal },
  )
  // 已有经验，只问表现最好的那个
  assert.equal(calls.length, 1)
  assert.match(second!.content, new RegExp(`${calls[0]}-1`))
})

test('已有经验时，选中的后端失败就换下一个，并标注失败后端', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-search-fallback-'))
  try {
    await mkdir(join(root, '.dsh/memory'), { recursive: true })
    // 预置经验：a 的排序分高于 b，于是本次先问 a
    await writeFile(
      join(root, '.dsh/memory/search-backends.json'),
      JSON.stringify({
        version: 1,
        updatedAt: 1,
        backends: {
          a: { quality: 1, calls: 1, failures: 0, totalMs: 1, lastAt: 1 },
          b: { quality: 0.5, calls: 1, failures: 0, totalMs: 1, lastAt: 1 },
        },
        byKind: {
          a: { en: { quality: 1, calls: 1, failures: 0 } },
          b: { en: { quality: 0.5, calls: 1, failures: 0 } },
        },
      }),
    )

    const calls: string[] = []
    const ctx = await setupWithFs([failing('a', calls), stub('b', [source('b', 1)], calls)], root)
    const [result] = await ctx.tools.execute(
      [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
      { signal },
    )

    const text = result!.content
    assert.deepEqual(calls, ['a', 'b'])
    assert.match(text, /b-1/)
    assert.match(text, /以下后端未返回结果/)
    assert.match(text, /a：q 检索失败（a down）/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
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

test('暖机结束后空结果仍会换下一个后端', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-search-empty-'))
  try {
    await mkdir(join(root, '.dsh/memory'), { recursive: true })
    // 两个后端都已有该语言样本，且 a 的历史表现更好，本次先问 a
    await writeFile(
      join(root, '.dsh/memory/search-backends.json'),
      JSON.stringify({
        version: 1,
        updatedAt: 1,
        backends: {
          a: { quality: 1, calls: 1, failures: 0, totalMs: 1, lastAt: 1 },
          b: { quality: 0.5, calls: 1, failures: 0, totalMs: 1, lastAt: 1 },
        },
        byKind: {
          a: { zh: { quality: 1, calls: 1, failures: 0 } },
          b: { zh: { quality: 0.5, calls: 1, failures: 0 } },
        },
      }),
    )

    const calls: string[] = []
    const ctx = await setupWithFs([stub('a', [], calls), stub('b', rich('b'), calls)], root)
    const [result] = await ctx.tools.execute(
      [{ id: 'c1', name: 'web_search', arguments: { queries: ['测试'] } }],
      { signal },
    )

    // 不在暖机期，仍然要因为 a 返回空结果而换到 b
    assert.deepEqual(calls, ['a', 'b'])
    assert.match(result!.content, /b-1/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('首个后端返回空结果时继续问下一个，空结果不计为失败', async () => {
  const calls: string[] = []
  const ctx = await setup([stub('a', [], calls), stub('b', rich('b'), calls)])

  const [result] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )

  assert.deepEqual(calls, ['a', 'b'])
  assert.match(result!.content, /b-1/)
  assert.doesNotMatch(result!.content, /以下后端未返回结果/)
})

test('返回过空结果的后端下次排到后面', async () => {
  const calls: string[] = []
  const ctx = await setup([stub('a', [], calls), stub('b', rich('b'), calls)])

  await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['q'] } }],
    { signal },
  )
  assert.deepEqual(calls, ['a', 'b'])

  const [second] = await ctx.tools.execute(
    [{ id: 'c2', name: 'web_search', arguments: { queries: ['q2'] } }],
    { signal },
  )
  // 上一次只有 b 拿到结果，这次直接问 b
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

test('重启后按持久化的后端经验直接选首个后端', async () => {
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
    // 上次拿到结果的是 b，这次只问 b
    assert.deepEqual(secondCalls, ['b'])
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})
