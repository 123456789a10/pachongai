import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Llm from '@coridis/llm'
import * as Continue from '@coridis/llm-continue'
import type { LlmAdapter, LlmStreamChunk } from '@coridis/llm'

/** 按脚本产出流的适配器：每次被调用取下一段脚本。 */
function scripted(script: LlmStreamChunk[][]): { adapter: LlmAdapter; calls: () => number } {
  let calls = 0
  return {
    calls: () => calls,
    adapter: {
      provider: 'fake',
      async *stream() {
        const frames = script[Math.min(calls, script.length - 1)]!
        calls += 1
        yield* frames
      },
    },
  }
}

async function setup(
  script: LlmStreamChunk[][],
  config: Record<string, unknown> = {},
): Promise<{ calls: () => number; drain: () => Promise<LlmStreamChunk[]> }> {
  const ctx = new Context()
  await ctx.plugin(Llm, { defaultProvider: 'fake' })
  const { adapter, calls } = scripted(script)
  ctx.llm.registerAdapter(adapter)
  await ctx.plugin(Continue as never, config as never)
  const drain = async () => {
    const out: LlmStreamChunk[] = []
    for await (const chunk of ctx.llm.stream(
      { provider: 'fake', model: 'fake', messages: [{ role: 'user', content: '写一篇长文' }] },
      new AbortController().signal,
    )) {
      out.push(chunk)
    }
    return out
  }
  return { calls, drain }
}

function text(out: LlmStreamChunk[]): string {
  return out.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text).join('')
}

test('撞到输出上限时自动续写，正文拼成完整一段', async () => {
  const { calls, drain } = await setup([
    [{ type: 'text-delta', text: '第一段。' }, { type: 'finish', reason: 'length' }],
    [{ type: 'text-delta', text: '第二段。' }, { type: 'finish', reason: 'stop' }],
  ])

  const out = await drain()
  assert.equal(text(out), '第一段。第二段。')
  assert.equal(calls(), 2)
  assert.deepEqual(out.at(-1), { type: 'finish', reason: 'stop' })
})

test('正常结束时不会多发一次请求', async () => {
  const { calls, drain } = await setup([
    [{ type: 'text-delta', text: '完整回答。' }, { type: 'finish', reason: 'stop' }],
  ])

  assert.equal(text(await drain()), '完整回答。')
  assert.equal(calls(), 1)
})

test('连续截断时续写次数有上限，最后如实报告 length', async () => {
  const truncated: LlmStreamChunk[] = [
    { type: 'text-delta', text: '还没写完。' },
    { type: 'finish', reason: 'length' },
  ]
  const { calls, drain } = await setup([truncated], { maxContinuations: 2 })

  const out = await drain()
  assert.equal(calls(), 3, '首次请求 + 两次续写')
  assert.deepEqual(out.at(-1), { type: 'finish', reason: 'length' })
})

test('maxContinuations=0 时完全不介入', async () => {
  const { calls, drain } = await setup(
    [[{ type: 'text-delta', text: '半句' }, { type: 'finish', reason: 'length' }]],
    { maxContinuations: 0 },
  )

  await drain()
  assert.equal(calls(), 1)
})

test('工具调用被截断时不续写，避免拼出坏 JSON', async () => {
  const { calls, drain } = await setup([
    [
      { type: 'tool-call', call: { id: 'c1', name: 'web_search', arguments: { queries: ['甲'] } } },
      { type: 'finish', reason: 'length' },
    ],
  ])

  await drain()
  assert.equal(calls(), 1)
})

test('撞到长度上限但一个正文字都没写出时不续写，避免交接话术污染正文', async () => {
  const { calls, drain } = await setup([
    [{ type: 'finish', reason: 'length' }],
  ])

  await drain()
  assert.equal(calls(), 1)
})
