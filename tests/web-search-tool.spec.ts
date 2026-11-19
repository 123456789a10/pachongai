import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Tools from '@coridis/tools'
import Web, { type WebSearchProvider, type WebSearchSource } from '@coridis/web'
import Robots from '@coridis/robots'
import * as ToolWeb from '@coridis/tool-web'

const signal = new AbortController().signal

function source(id: string, title?: string, summary?: string): WebSearchSource {
  return {
    url: `https://x.test/${id}`,
    ...title === undefined ? {} : { title },
    ...summary === undefined ? {} : { summary },
  }
}

async function setup(search: WebSearchProvider, maxResults = 2): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(Tools)
  await ctx.plugin(Web, { searchProvider: search.id })
  await ctx.plugin(Robots, { userAgent: 'coridis-test/0.1' })
  ctx.web.registerSearchProvider(search)
  await ctx.plugin(ToolWeb as never, { fetch: false, searchMaxResults: maxResults } as never)
  return ctx
}

function fakeSearch(truncated = false): WebSearchProvider {
  return {
    id: 'fake',
    available: () => true,
    async search(request) {
      if (request.query === 'a') {
        return { sources: [source('1', '标题一'), source('2')], truncated }
      }
      return { sources: [source('2'), source('3', '标题三', '摘要三')], truncated: false }
    },
  }
}

test('多查询去重合并后按上限截断，并给出引用要求', async () => {
  const ctx = await setup(fakeSearch())
  const [result] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['a', ' b ', 'a'] } }],
    { signal },
  )

  const text = result!.content
  assert.equal(result!.isError, undefined)
  assert.match(text, /外部网页内容/)
  assert.match(text, /- \[标题一\]\(https:\/\/x\.test\/1\)/)
  assert.match(text, /- \[x\.test\]\(https:\/\/x\.test\/2\)/)
  assert.doesNotMatch(text, /x\.test\/3/)
  assert.match(text, /仅显示前 2 条/)
  assert.match(text, /Markdown 链接/)
})

test('provider 自己截断时也输出截断说明', async () => {
  const ctx = await setup(fakeSearch(true), 10)
  const [result] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['a'] } }],
    { signal },
  )
  assert.match(result!.content, /仅显示前 2 条/)
})

test('非法 queries 归一为工具失败而不是抛出', async () => {
  const ctx = await setup(fakeSearch())

  const cases = [
    { queries: [] },
    { queries: ['  '] },
    { queries: Array.from({ length: 11 }, (_, index) => `q${index}`) },
  ]
  for (const args of cases) {
    const [result] = await ctx.tools.execute(
      [{ id: 'c1', name: 'web_search', arguments: args }],
      { signal },
    )
    assert.equal(result!.isError, true)
    assert.match(result!.content, /quer(?:y|ies)/)
  }
})
