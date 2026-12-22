import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Llm from '@coridis/llm'
import * as Retry from '@coridis/llm-retry'
import type { LlmAdapter, LlmStreamChunk } from '@coridis/llm'

/** 造一个 undici 形态的传输故障：外层 `fetch failed`，原因在 `cause`。 */
function socketError(code = 'UND_ERR_SOCKET', message = 'other side closed'): Error {
  const cause = Object.assign(new Error(message), { code })
  return new TypeError('fetch failed', { cause })
}

/**
 * 按脚本产出流的适配器：脚本项是帧数组或抛错。
 * 记录被调用的次数，便于断言是否真的重发。
 */
function scripted(script: (Error | LlmStreamChunk[])[]): { adapter: LlmAdapter; calls: () => number } {
  let calls = 0
  return {
    calls: () => calls,
    adapter: {
      provider: 'flaky',
      async *stream(_request, signal) {
        const step = script[Math.min(calls, script.length - 1)]!
        calls += 1
        if (step instanceof Error) throw step
        for (const chunk of step) {
          if (signal.aborted) throw new Error('aborted by test')
          yield chunk
        }
      },
    },
  }
}

async function setup(
  script: (Error | LlmStreamChunk[])[],
  config: Record<string, unknown> = {},
): Promise<{ ctx: Context; calls: () => number; drain: (signal?: AbortSignal) => Promise<LlmStreamChunk[]> }> {
  const ctx = new Context()
  await ctx.plugin(Llm, { defaultProvider: 'flaky' })
  const { adapter, calls } = scripted(script)
  ctx.llm.registerAdapter(adapter)
  await ctx.plugin(Retry as never, { baseDelayMs: 1, maxDelayMs: 1, ...config } as never)
  const drain = async (signal = new AbortController().signal) => {
    const out: LlmStreamChunk[] = []
    for await (const chunk of ctx.llm.stream(
      { provider: 'flaky', model: 'fake', messages: [{ role: 'user', content: '你好' }] },
      signal,
    )) {
      out.push(chunk)
    }
    return out
  }
  return { ctx, calls, drain }
}

test('首帧之前的传输故障会自动重试', async () => {
  const { calls, drain } = await setup([
    socketError(),
    [{ type: 'text-delta', text: '重试成功' }, { type: 'finish', reason: 'stop' }],
  ])

  const chunks = await drain()
  assert.equal(calls(), 2, '应当重发一次')
  assert.deepEqual(
    chunks.map((chunk) => chunk.type),
    ['text-delta', 'finish'],
  )
})

test('重试次数有上限，用尽后抛出最后一个错误', async () => {
  const { calls, drain } = await setup([socketError()], { maxAttempts: 3 })
  await assert.rejects(drain, /fetch failed/)
  assert.equal(calls(), 3, '总尝试次数应等于 maxAttempts')
})

test('maxAttempts=1 时完全不重试', async () => {
  const { calls, drain } = await setup([socketError()], { maxAttempts: 1 })
  await assert.rejects(drain, /fetch failed/)
  assert.equal(calls(), 1)
})

test('已经产出过帧之后断连，不重发以免重复显示', async () => {
  const ctx = new Context()
  await ctx.plugin(Llm, { defaultProvider: 'half' })
  let calls = 0
  ctx.llm.registerAdapter({
    provider: 'half',
    async *stream() {
      calls += 1
      yield { type: 'text-delta', text: '前半段' }
      throw socketError()
    },
  })
  await ctx.plugin(Retry as never, { baseDelayMs: 1, maxDelayMs: 1 } as never)

  const seen: string[] = []
  await assert.rejects(async () => {
    for await (const chunk of ctx.llm.stream(
      { provider: 'half', model: 'fake', messages: [{ role: 'user', content: '你好' }] },
      new AbortController().signal,
    )) {
      if (chunk.type === 'text-delta') seen.push(chunk.text)
    }
  }, /fetch failed/)
  assert.equal(calls, 1, '已经产出帧就不该重发')
  assert.deepEqual(seen, ['前半段'])
})

test('不可重试的错误直接抛出，不做退避等待', async () => {
  const { calls, drain } = await setup([
    new Error('coridis/anthropic: HTTP 401 {"error":"invalid api key"}'),
  ])
  await assert.rejects(drain, /HTTP 401/)
  assert.equal(calls(), 1, '鉴权失败重试没有意义')
})

test('5xx 与 429 属于可重试', async () => {
  for (const status of ['HTTP 502 Bad Gateway', 'HTTP 429 Too Many Requests']) {
    const { calls, drain } = await setup([
      new Error(`coridis/anthropic: ${status}`),
      [{ type: 'text-delta', text: '好' }, { type: 'finish', reason: 'stop' }],
    ])
    await drain()
    assert.equal(calls(), 2, `${status} 应当重试`)
  }
})

test('信号中止时不再重试，抛出的是取消', async () => {
  const ctx = new Context()
  await ctx.plugin(Llm, { defaultProvider: 'aborting' })
  let calls = 0
  ctx.llm.registerAdapter({
    provider: 'aborting',
    async *stream(_request, signal) {
      calls += 1
      await new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('用户取消')), { once: true })
      })
      yield { type: 'finish', reason: 'stop' }
    },
  })
  await ctx.plugin(Retry as never, { baseDelayMs: 5, maxDelayMs: 5 } as never)

  const controller = new AbortController()
  const drain = (async () => {
    for await (const _ of ctx.llm.stream(
      { provider: 'aborting', model: 'fake', messages: [{ role: 'user', content: '你好' }] },
      controller.signal,
    )) {
      // 不应有帧
    }
  })()
  while (calls === 0) await new Promise((r) => setTimeout(r, 1))
  controller.abort(new Error('用户取消'))
  await assert.rejects(drain, /用户取消/)
  assert.equal(calls, 1, '取消后不应再发起请求')
})

test('llm/retry 事件带上了尝试次数与原因', async () => {
  const { ctx, drain } = await setup([
    socketError('UND_ERR_SOCKET', 'other side closed'),
    [{ type: 'text-delta', text: '好' }, { type: 'finish', reason: 'stop' }],
  ])
  const events: unknown[] = []
  ctx.on('llm/retry', (info) => events.push(info))

  await drain()
  assert.equal(events.length, 1)
  const info = events[0] as { attempt: number; maxAttempts: number; provider: string; reason: string }
  assert.equal(info.attempt, 1)
  assert.equal(info.maxAttempts, 3)
  assert.equal(info.provider, 'flaky')
  assert.match(info.reason, /other side closed/)
})

test('模型返回空消息时重发一次，不把空轮交给上层', async () => {
  const { calls, drain } = await setup([
    [{ type: 'finish', reason: 'stop' }],
    [{ type: 'text-delta', text: '这次有内容' }, { type: 'finish', reason: 'stop' }],
  ])
  const chunks = await drain()
  assert.equal(calls(), 2, '空返回应当重发')
  assert.deepEqual(
    chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text),
    ['这次有内容'],
  )
})

test('空返回重发也失败时，如实交回空结果而不是一直重试', async () => {
  const { calls, drain } = await setup([[{ type: 'finish', reason: 'stop' }]])
  const chunks = await drain()
  assert.equal(calls(), 3, '重试次数受 maxAttempts 约束')
  assert.equal(chunks.filter((chunk) => chunk.type === 'text-delta').length, 0)
})

test('失败退场时先把已收到的用量交出，再抛出错误', async () => {
  const ctx = new Context()
  await ctx.plugin(Llm, { defaultProvider: 'half' })
  ctx.llm.registerAdapter({
    provider: 'half',
    async *stream() {
      yield { type: 'text-delta', text: '半句' }
      yield { type: 'usage', inputTokens: 40, outputTokens: 6 }
      throw socketError()
    },
  })
  // maxAttempts=1：直接走失败退场分支
  await ctx.plugin(Retry as never, { baseDelayMs: 1, maxDelayMs: 1, maxAttempts: 1 } as never)

  const chunks: LlmStreamChunk[] = []
  await assert.rejects(async () => {
    for await (const chunk of ctx.llm.stream(
      { provider: 'half', model: 'fake', messages: [{ role: 'user', content: '你好' }] },
      new AbortController().signal,
    )) {
      chunks.push(chunk)
    }
  }, /fetch failed/)
  assert.deepEqual(
    chunks.filter((chunk) => chunk.type === 'usage'),
    [{ type: 'usage', inputTokens: 40, outputTokens: 6 }],
  )
})

test('信号中止时也交出已收到的用量', async () => {
  const ctx = new Context()
  await ctx.plugin(Llm, { defaultProvider: 'cancel' })
  ctx.llm.registerAdapter({
    provider: 'cancel',
    async *stream(_request, signal) {
      yield { type: 'usage', inputTokens: 30, outputTokens: 2 }
      await new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('取消')), { once: true })
      })
    },
  })
  await ctx.plugin(Retry as never, { baseDelayMs: 1, maxDelayMs: 1 } as never)

  const controller = new AbortController()
  setTimeout(() => controller.abort(new Error('取消')), 20)
  const chunks: LlmStreamChunk[] = []
  await assert.rejects(async () => {
    for await (const chunk of ctx.llm.stream(
      { provider: 'cancel', model: 'fake', messages: [{ role: 'user', content: '你好' }] },
      controller.signal,
    )) {
      chunks.push(chunk)
    }
  }, /取消/)
  assert.deepEqual(
    chunks.filter((chunk) => chunk.type === 'usage'),
    [{ type: 'usage', inputTokens: 30, outputTokens: 2 }],
  )
})
