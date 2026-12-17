import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Tools from '@coridis/tools'
import Web, { type WebSearchProvider, type WebSearchSource } from '@coridis/web'
import * as ToolWebSearch from '@coridis/tool-web-search'

const signal = new AbortController().signal

function source(id: string, title?: string, summary?: string): WebSearchSource {
  return {
    url: `https://x.test/${id}`,
    ...title === undefined ? {} : { title },
    ...summary === undefined ? {} : { summary },
  }
}

async function setup(
  search: WebSearchProvider,
  maxResults = 2,
  extra: Record<string, unknown> = {},
): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(Tools)
  await ctx.plugin(Web, { searchProvider: search.id })
  ctx.web.registerSearchProvider(search)
  await ctx.plugin(ToolWebSearch as never, { maxResults, ...extra } as never)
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
  // 摘要只是索引：必须交代何时改用 web_fetch 读正文
  assert.match(text, /web_fetch/)
  assert.match(text, /必须先用 web_fetch 读取正文/)
  assert.match(text, /robots 拒绝/)
  // 计数类问题给多个快照时，要优先取原值而不是跨时点推算
  assert.match(text, /快照原值/)
  assert.match(text, /不要根据某两个时点的差值推算/)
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

test('同一检索词本轮第二次只回指针，不重复检索', async () => {
  let calls = 0
  const counting: WebSearchProvider = {
    id: 'counting',
    available: () => true,
    async search() {
      calls += 1
      return { sources: [source('1', '标题一')], truncated: false }
    },
  }
  const ctx = await setup(counting)

  const [first] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['赵泠 回答数'] } }],
    { signal },
  )
  assert.match(first!.content, /标题一/)
  assert.equal(calls, 1)

  const [second] = await ctx.tools.execute(
    [{ id: 'c2', name: 'web_search', arguments: { queries: ['赵泠 回答数'] } }],
    { signal },
  )
  assert.equal(calls, 1, '重复检索词不应再次打到后端')
  assert.match(second!.content, /本轮已经搜过/)
  assert.doesNotMatch(second!.content, /标题一/)
})

test('同一批里既有新词也有旧词时，只搜新词并注明跳过了哪些', async () => {
  const seen: string[] = []
  const counting: WebSearchProvider = {
    id: 'counting',
    available: () => true,
    async search(request) {
      seen.push(request.query)
      return { sources: [source(request.query, `标题-${request.query}`)], truncated: false }
    },
  }
  const ctx = await setup(counting)

  await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['甲'] } }],
    { signal },
  )
  const [mixed] = await ctx.tools.execute(
    [{ id: 'c2', name: 'web_search', arguments: { queries: ['甲', '乙'] } }],
    { signal },
  )

  assert.deepEqual(seen, ['甲', '乙'])
  assert.match(mixed!.content, /标题-乙/)
  assert.match(mixed!.content, /未重复检索：甲/)
})

test('新一轮开始后清空检索记录，追问可以重搜同一词', async () => {
  let calls = 0
  const counting: WebSearchProvider = {
    id: 'counting',
    available: () => true,
    async search() {
      calls += 1
      return { sources: [source('1', '标题一')], truncated: false }
    },
  }
  const ctx = await setup(counting)
  const agent = { id: 'a1' } as never

  ctx.emit('agent/status', agent, 'running')
  await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['甲'] } }],
    { signal },
  )
  ctx.emit('agent/status', agent, 'idle')
  ctx.emit('agent/status', agent, 'running')
  await ctx.tools.execute(
    [{ id: 'c2', name: 'web_search', arguments: { queries: ['甲'] } }],
    { signal },
  )

  assert.equal(calls, 2)
})

test('一轮内检索词总量达上限后拒绝新检索，并催作答', async () => {
  let calls = 0
  const counting: WebSearchProvider = {
    id: 'counting',
    available: () => true,
    async search() {
      calls += 1
      return { sources: [source('1', '标题一')], truncated: false }
    },
  }
  const ctx = new Context()
  await ctx.plugin(Tools)
  await ctx.plugin(Web, { searchProvider: counting.id })
  ctx.web.registerSearchProvider(counting)
  await ctx.plugin(ToolWebSearch as never, { maxQueriesPerTurn: 2 } as never)

  await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['甲', '乙'] } }],
    { signal },
  )
  const [blocked] = await ctx.tools.execute(
    [{ id: 'c2', name: 'web_search', arguments: { queries: ['丙'] } }],
    { signal },
  )

  assert.equal(calls, 2, '达到上限后不该再发请求')
  assert.match(blocked!.content, /已达上限/)
  assert.match(blocked!.content, /用已经拿到的摘要作答/)
})

test('工具超时且一条结果都没拿到时，这个词不算搜过，换词重试仍会真搜', async () => {
  // 回执里写着「换更短的检索词再试一次」；若这次把词记成已搜过，
  // 模型照做时会被告知「已经搜过」，只能空手作答
  let calls = 0
  const slow: WebSearchProvider = {
    id: 'slow',
    available: () => true,
    async search(_request, signal) {
      calls += 1
      await new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')))
      })
      return { sources: [], truncated: false }
    },
  }
  const ctx = await setup(slow, 2, { timeoutMs: 300 })
  const [first] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['慢词'] } }],
    { signal },
  )
  assert.match(first!.content, /检索超时/)
  assert.equal(calls, 1)

  const [second] = await ctx.tools.execute(
    [{ id: 'c2', name: 'web_search', arguments: { queries: ['慢词'] } }],
    { signal },
  )
  assert.doesNotMatch(second!.content, /本轮已经搜过/)
  assert.equal(calls, 2)
})

test('没有任何可用的搜索后端时说明是配置问题，不让模型换词重搜', async () => {
  const ctx = new Context()
  await ctx.plugin(Tools)
  await ctx.plugin(Web)
  await ctx.plugin(ToolWebSearch as never, { maxResults: 2 } as never)

  const [result] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['任意词'] } }],
    { signal },
  )
  assert.match(result!.content, /没有可用的搜索后端/)
  assert.match(result!.content, /换词重搜不会成功/)
})

test('只换数字的检索被拦下，换年份或换型号照常执行', async () => {
  const seen: string[] = []
  const counting: WebSearchProvider = {
    id: 'counting',
    available: () => true,
    async search(request) {
      seen.push(request.query)
      return { sources: [source(request.query, `标题-${request.query}`)], truncated: false }
    },
  }
  const ctx = await setup(counting)

  await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['赵泠 回答 21,526'] } }],
    { signal },
  )
  const [blocked] = await ctx.tools.execute(
    [{ id: 'c2', name: 'web_search', arguments: { queries: ['赵泠 回答 21,477', '赵泠 回答 21526'] } }],
    { signal },
  )

  assert.deepEqual(seen, ['赵泠 回答 21,526'])
  assert.match(blocked!.content, /只差数字/)
  assert.match(blocked!.content, /用已经拿到的来源作答/)

  // 年份与四位以内的型号是检索方向，换了照常搜
  await ctx.tools.execute(
    [{ id: 'c3', name: 'web_search', arguments: { queries: ['2024 年 GDP', '2025 年 GDP'] } }],
    { signal },
  )
  await ctx.tools.execute(
    [{ id: 'c4', name: 'web_search', arguments: { queries: ['GTX 1080 评测', 'GTX 2060 评测'] } }],
    { signal },
  )
  assert.deepEqual(seen.slice(1), ['2024 年 GDP', '2025 年 GDP', 'GTX 1080 评测', 'GTX 2060 评测'])
})

test('同一批里既有只换数字的旧意图也有新词时，只搜新词', async () => {
  const seen: string[] = []
  const counting: WebSearchProvider = {
    id: 'counting',
    available: () => true,
    async search(request) {
      seen.push(request.query)
      return { sources: [source(request.query, `标题-${request.query}`)], truncated: false }
    },
  }
  const ctx = await setup(counting)

  await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['赵泠 回答 21,526'] } }],
    { signal },
  )
  const [mixed] = await ctx.tools.execute(
    [{ id: 'c2', name: 'web_search', arguments: { queries: ['赵泠 回答 21,477', '赵泠 学历'] } }],
    { signal },
  )

  assert.deepEqual(seen, ['赵泠 回答 21,526', '赵泠 学历'])
  assert.match(mixed!.content, /标题-赵泠 学历/)
  assert.match(mixed!.content, /只差数字、未执行/)
})

test('web_fetch 广播整站 robots 拒绝后，来源列表标出该站不可抓', async () => {
  const ctx = await setup({
    id: 'counting',
    available: () => true,
    async search() {
      return {
        sources: [
          { url: 'https://www.zhihu.com/people/MarryMea', title: '赵泠 - 知乎', snippet: '回答 21,477' },
          { url: 'https://example.org/a', title: '其他来源', snippet: '说明' },
        ],
        truncated: false,
      }
    },
  })

  ctx.emit('web/site-disallowed', 'www.zhihu.com', '/')
  const [result] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['赵泠 回答数'] } }],
    { signal },
  )

  const text = result!.content
  assert.match(text, /zhihu\.com\/people\/MarryMea[^\n]*robots 禁止抓取/)
  assert.doesNotMatch(text, /example\.org\/a[^\n]*robots 禁止抓取/)
})

test('新一轮开始时清空整站 robots 记录，追问里重新标注', async () => {
  const ctx = await setup({
    id: 'counting',
    available: () => true,
    async search() {
      return {
        sources: [{ url: 'https://www.zhihu.com/people/MarryMea', title: '赵泠 - 知乎' }],
        truncated: false,
      }
    },
  })
  const agent = { id: 'a1' } as never

  ctx.emit('agent/status', agent, 'running')
  ctx.emit('web/site-disallowed', 'www.zhihu.com', '/')
  ctx.emit('agent/status', agent, 'idle')
  ctx.emit('agent/status', agent, 'running')

  const [result] = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_search', arguments: { queries: ['赵泠 回答数'] } }],
    { signal },
  )
  assert.doesNotMatch(result!.content, /robots 禁止抓取/)
})
