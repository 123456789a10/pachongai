import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import Session from '@coridis/session'
import Tools from '@coridis/tools'
import SystemPrompt from '@coridis/system-prompt'
import AgentRegistry from '@coridis/agent'
import Llm, { markAuxiliary } from '@coridis/llm'
import AgentLoop from '@coridis/agent-loop'
import Web from '@coridis/web'
import Html from '@coridis/html-cheerio'
import Robots from '@coridis/robots'
import { registerLocalFetch } from './support/local-fetch.ts'
import * as Paginate from '@coridis/tool-paginate'
import * as Bridge from '@coridis/obs-event-bridge'

test('观测桥从工具钩子推导 start / end 与耗时', async () => {
  const ctx = new Context()
  await ctx.plugin(Tools)
  await ctx.plugin(Bridge)
  ctx.tools.register({
    name: 'echo',
    description: '回声',
    parameters: { type: 'object', properties: {} },
    execute: async (args) => args,
  })

  const seen: string[] = []
  ctx.on('obs/tool-start', (call) => seen.push(`start:${call.name}`))
  ctx.on('obs/tool-end', (call, result, durationMs) => {
    seen.push(`end:${call.name}:${result.isError ? 'error' : 'ok'}:${typeof durationMs}`)
  })

  await ctx.tools.execute([{ id: 'c1', name: 'echo', arguments: { a: 1 } }])
  assert.deepEqual(seen, ['start:echo', 'end:echo:ok:number'])
})

test('工具失败时 end 仍会发出并标记', async () => {
  const ctx = new Context()
  await ctx.plugin(Tools)
  await ctx.plugin(Bridge)
  ctx.tools.register({
    name: 'boom',
    description: '必失败',
    parameters: { type: 'object', properties: {} },
    execute: async () => {
      throw new Error('炸了')
    },
  })

  const ends: { name: string; isError?: boolean }[] = []
  ctx.on('obs/tool-end', (call, result) => ends.push({ name: call.name, isError: result.isError }))
  await ctx.tools.execute([{ id: 'c1', name: 'boom', arguments: {} }])
  assert.deepEqual(ends, [{ name: 'boom', isError: true }])
})

test('观测桥从 llm/stream 转发逐片增量，且不改变原流', async () => {
  const ctx = new Context()
  await ctx.plugin(Session)
  await ctx.plugin(Tools)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(Llm, { defaultProvider: 'fake' })
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: () =>
      (async function* () {
        yield { type: 'text-delta', text: '你' }
        yield { type: 'text-delta', text: '好' }
        yield { type: 'finish', reason: 'stop' }
      })(),
  })
  await ctx.plugin(Bridge)
  await ctx.plugin(AgentLoop, { maxSteps: 3, defaultModel: 'm' })

  const deltas: string[] = []
  ctx.on('llm/delta', (text) => deltas.push(text))

  const session = ctx.sessions.create()
  await ctx.agentLoop.submit(session.id, '你好')

  assert.deepEqual(deltas, ['你', '好'])

  const assistant = session.events.find((event) => event.type === 'assistant/message')
  assert.ok(assistant, '增量之外仍应落一条完整消息')
  assert.equal((assistant.data as { text: string }).text, '你好')
})

test('观测桥把用量帧转成 obs/llm-usage，逐轮可累计', async () => {
  const ctx = new Context()
  await ctx.plugin(Tools)
  await ctx.plugin(Llm, { defaultProvider: 'fake' })
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: () =>
      (async function* () {
        yield { type: 'text-delta', text: '好' }
        yield { type: 'usage', inputTokens: 1200, outputTokens: 30 }
        yield { type: 'finish', reason: 'stop' }
      })(),
  })
  await ctx.plugin(Bridge)

  const seen: string[] = []
  ctx.on('obs/llm-usage', (usage) => seen.push(`${usage.inputTokens}/${usage.outputTokens}`))
  for await (const _ of ctx.llm.stream({ provider: 'fake', model: 'm', messages: [] }, new AbortController().signal)) {
    void _
  }
  assert.deepEqual(seen, ['1200/30'])
})

test('分页采集每翻一页播报一次进度', async () => {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/robots.txt') {
      res.end('User-agent: *\nAllow: /\n')
      return
    }
    const page = Number(url.searchParams.get('page') ?? '1')
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end(`<html><body><ul class="l"><li><a href="/d/${page}">第${page}页</a></li></ul></body></html>`)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()

  try {
    const ctx = new Context()
    await ctx.plugin(Tools)
    await ctx.plugin(Web, {})
    registerLocalFetch(ctx)
    await ctx.plugin(Html, {})
    await ctx.plugin(Robots, { userAgent: 'coridis-bot/0.1' })
    Paginate.apply(ctx, {})

    const progress: string[] = []
    ctx.on('task/progress', (p) => progress.push(`${p.done}/${p.total}:${p.rows}`))

    await ctx.tools.execute([
      {
        id: 'c1',
        name: 'crawl_pages',
        arguments: {
          url: `http://127.0.0.1:${port}/list?page={page}`,
          item_selector: '.l li',
          fields: { 标题: 'a' },
          max_pages: 2,
          format: 'json',
        },
      },
    ])

    assert.deepEqual(progress, ['1/2:1', '2/2:2'])
  } finally {
    server.close()
  }
})

test('辅助请求（识图）的增量不发成 llm/delta，用量照常累计', async () => {
  const ctx = new Context()
  await ctx.plugin(Tools)
  await ctx.plugin(Llm, { defaultProvider: 'fake' })
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: () =>
      (async function* () {
        yield { type: 'text-delta', text: '识图结果' }
        yield { type: 'usage', inputTokens: 30, outputTokens: 5 }
        yield { type: 'finish', reason: 'stop' }
      })(),
  })
  await ctx.plugin(Bridge)

  const deltas: string[] = []
  const usage: Array<{ inputTokens: number; outputTokens: number }> = []
  ctx.on('llm/delta', (text) => deltas.push(text))
  ctx.on('obs/llm-usage', (item) => usage.push(item))

  const request = markAuxiliary({ provider: 'fake', model: 'm', messages: [] })
  for await (const _ of ctx.llm.stream(request, new AbortController().signal)) {}

  assert.deepEqual(deltas, [])
  assert.deepEqual(usage, [{ inputTokens: 30, outputTokens: 5 }])
})
