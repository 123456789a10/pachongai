import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import SessionStore from '@coridis/session'
import ToolRegistry from '@coridis/tools'
import SystemPrompt from '@coridis/system-prompt'
import AgentRegistry from '@coridis/agent'
import * as Budget from '@coridis/task-budget'

const AGENT = {
  id: 'a1',
  session: { id: 's1' },
  status: 'running',
  send: async () => {},
  cancel: () => {},
  provider: 'fake',
  model: 'fake',
  setModel: () => {},
} as never

async function setup(config: Record<string, unknown> = {}): Promise<{ ctx: Context; prompt: () => string }> {
  const ctx = new Context()
  await ctx.plugin(SessionStore, {})
  await ctx.plugin(ToolRegistry, {})
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(AgentRegistry, {})
  await ctx.plugin(Budget as never, config as never)
  return { ctx, prompt: () => ctx.systemPrompt.assemble().text }
}

/** 让时钟看起来过去了 `ms` 毫秒：本轮开始时刻被推到过去。 */
function rewind(ctx: Context, ms: number): void {
  const startedAt = Date.now() - ms
  // 直接驱动状态机：running 只在首次记录开始时刻，因此先 idle 再 running
  ctx.emit('agent/status', AGENT, 'idle')
  const realNow = Date.now
  Date.now = () => startedAt
  ctx.emit('agent/status', AGENT, 'running')
  Date.now = realNow
}

test('时间充裕时提示词里没有预算段', async () => {
  const { ctx, prompt } = await setup({ totalMs: 180_000, warnMs: 70_000 })
  ctx.emit('agent/status', AGENT, 'running')
  assert.ok(!prompt().includes('只剩约'))
})

test('进入预警窗口后要求停止检索并立即作答', async () => {
  const { ctx, prompt } = await setup({ totalMs: 180_000, warnMs: 70_000 })
  rewind(ctx, 120_000)
  const text = prompt()
  assert.match(text, /只剩约 60 秒/)
  assert.match(text, /立即用已经拿到的信息作答/)
  assert.match(text, /先给出你要选的唯一答案/)
})

test('材料不足时也要求给出最终回复', async () => {
  const { ctx, prompt } = await setup({ totalMs: 180_000, warnMs: 70_000 })
  rewind(ctx, 120_000)
  assert.match(prompt(), /必须给出最终回复/)
  assert.match(prompt(), /最佳猜测/)
})

test('硬时限后拒绝新工具调用，回执说明不要再调工具', async () => {
  const { ctx } = await setup({ totalMs: 180_000, warnMs: 70_000, minReserveMs: 45_000, maxReserveMs: 90_000 })
  let ran = 0
  ctx.tools.register({
    name: 'noop',
    description: '测试用',
    parameters: { type: 'object', properties: {} },
    execute: async () => {
      ran += 1
      return '跑了'
    },
  })
  rewind(ctx, 140_000)

  const [result] = await ctx.tools.execute([{ id: 'c1', name: 'noop', arguments: {} }], {})
  assert.equal(ran, 0, '硬时限后不该真的执行')
  assert.equal(result?.isError, true)
  assert.match(String(result?.content), /时间预算已用尽/)
  assert.match(String(result?.content), /不要再调用任何工具/)
})

test('硬时限之前工具照常执行', async () => {
  const { ctx } = await setup({ totalMs: 180_000, warnMs: 70_000, minReserveMs: 45_000, maxReserveMs: 90_000 })
  let ran = 0
  ctx.tools.register({
    name: 'noop',
    description: '测试用',
    parameters: { type: 'object', properties: {} },
    execute: async () => {
      ran += 1
      return '跑了'
    },
  })
  rewind(ctx, 100_000)

  const [result] = await ctx.tools.execute([{ id: 'c1', name: 'noop', arguments: {} }], {})
  assert.equal(ran, 1)
  assert.equal(result?.isError, undefined)
})

test('一轮结束后预算重新计时', async () => {
  const { ctx, prompt } = await setup({ totalMs: 180_000, warnMs: 70_000 })
  rewind(ctx, 120_000)
  assert.match(prompt(), /只剩约/)
  ctx.emit('agent/status', AGENT, 'idle')
  ctx.emit('agent/status', AGENT, 'running')
  assert.ok(!prompt().includes('只剩约'), '新一轮不该继承上一轮的消耗')
})

test('enabled=false 时完全不干预', async () => {
  const { ctx, prompt } = await setup({ enabled: false, totalMs: 180_000, warnMs: 70_000 })
  rewind(ctx, 170_000)
  assert.ok(!prompt().includes('只剩约'))
})

test('硬时限后连同工具声明一起撤下，模型这一步只能写正文', async () => {
  const { ctx } = await setup({ totalMs: 180_000, warnMs: 70_000, minReserveMs: 45_000, maxReserveMs: 90_000 })
  ctx.tools.register({
    name: 'noop',
    description: '测试用',
    parameters: { type: 'object', properties: {} },
    execute: async () => '跑了',
  })
  rewind(ctx, 140_000)
  assert.deepEqual(ctx.tools.schemas().map((tool) => tool.name), ['noop'])

  await ctx.tools.execute([{ id: 'c1', name: 'noop', arguments: {} }], {})
  assert.deepEqual(ctx.tools.schemas().map((tool) => tool.name), [], '拒绝过一次之后不该再下发工具')
})

test('新一轮开始时工具声明恢复', async () => {
  const { ctx } = await setup({ totalMs: 180_000, warnMs: 70_000, minReserveMs: 45_000, maxReserveMs: 90_000 })
  ctx.tools.register({
    name: 'noop',
    description: '测试用',
    parameters: { type: 'object', properties: {} },
    execute: async () => '跑了',
  })
  rewind(ctx, 140_000)
  await ctx.tools.execute([{ id: 'c1', name: 'noop', arguments: {} }], {})
  assert.deepEqual(ctx.tools.schemas(), [])

  ctx.emit('agent/status', AGENT, 'idle')
  assert.deepEqual(ctx.tools.schemas().map((tool) => tool.name), ['noop'])
})

test('对外提供本轮剩余时间，供工具按剩余时间裁剪', async () => {
  const { ctx } = await setup({ totalMs: 180_000, warnMs: 70_000 })
  const budget = ctx.get('taskBudget') as
    | { remaining(): number | undefined; reserve?(): number | undefined }
    | undefined
  assert.ok(budget, 'task-budget 应提供 taskBudget 服务')
  assert.equal(budget.remaining(), undefined, '未开始时没有剩余时间')
  assert.equal(budget.reserve?.(), undefined, '未开始时没有作答预留')

  rewind(ctx, 60_000)
  assert.ok(Math.abs((budget.remaining() ?? 0) - 120_000) < 1_000, `实际 ${budget.remaining()}`)
  assert.equal(budget.reserve?.(), 25_000, '还没观测到慢响应时用保底预留')

  ctx.emit('agent/status', AGENT, 'idle')
  assert.equal(budget.remaining(), undefined, '一轮结束后清空')
})

/** 用给定耗时的假流跑一次 `llm/stream`，把响应时长喂给预算。 */
async function observeResponse(ctx: Context, ms: number): Promise<void> {
  const inner = () =>
    (async function* () {
      await new Promise((resolve) => setTimeout(resolve, ms))
      yield { type: 'text-delta' as const, text: 'x' }
      yield { type: 'finish' as const, reason: 'stop' as const }
    })()
  for await (const _ of ctx.waterfall(
    'llm/stream',
    { provider: 'fake', model: 'fake', messages: [] },
    new AbortController().signal,
    inner,
  )) {
    // 只关心耗时，不检查帧
  }
}

test('作答预留按本轮实测的最慢模型响应放大', async () => {
  const { ctx } = await setup({ totalMs: 180_000, warnMs: 70_000, minReserveMs: 25_000, maxReserveMs: 90_000, reserveFactor: 1.5 })
  const budget = ctx.get('taskBudget') as { reserve(): number | undefined }
  ctx.emit('agent/status', AGENT, 'running')

  await observeResponse(ctx, 40)
  assert.ok((budget.reserve() ?? 0) >= 25_000, '40 毫秒响应仍用保底预留')

  // 构造一次约 60 秒的响应，预留应抬到 90 秒（60 × 1.5 > 上限）
  const realNow = Date.now
  const base = realNow()
  let offset = 0
  Date.now = () => base + offset
  const origPromise = new Promise<void>((resolve) => setImmediate(resolve))
  await origPromise
  // 直接推进时钟模拟 60 秒响应：在 inner 调用前后各取一次 Date.now
  const inner = () =>
    (async function* () {
      offset = 60_000
      yield { type: 'finish' as const, reason: 'stop' as const }
    })()
  for await (const _ of ctx.waterfall(
    'llm/stream',
    { provider: 'fake', model: 'fake', messages: [] },
    new AbortController().signal,
    inner,
  )) {
    // 忽略
  }
  Date.now = realNow
  assert.equal(budget.reserve(), 90_000, '慢响应把作答预留抬到上限')

  ctx.emit('agent/status', AGENT, 'idle')
})

test('模型响应很慢时更早停止工具，避免最后写不完被平台杀掉', async () => {
  const { ctx } = await setup({ totalMs: 180_000, warnMs: 70_000, minReserveMs: 25_000, maxReserveMs: 90_000, reserveFactor: 1.5 })
  ctx.tools.register({
    name: 'noop',
    description: '测试用',
    parameters: { type: 'object', properties: {} },
    execute: async () => '跑了',
  })
  ctx.emit('agent/status', AGENT, 'running')

  // 模拟本轮已观测到一次 50 秒的响应，作答预留应被抬到 75 秒
  const realNow = Date.now
  const base = realNow()
  let offset = 0
  Date.now = () => base + offset
  const inner = () =>
    (async function* () {
      offset = 50_000
      yield { type: 'finish' as const, reason: 'stop' as const }
    })()
  for await (const _ of ctx.waterfall(
    'llm/stream',
    { provider: 'fake', model: 'fake', messages: [] },
    new AbortController().signal,
    inner,
  )) {
    // 忽略
  }
  // 此时已过 50 秒，再推到 110 秒（剩 70 秒，低于 75 秒预留）
  offset = 110_000

  const [result] = await ctx.tools.execute([{ id: 'c1', name: 'noop', arguments: {} }], {})
  Date.now = realNow
  assert.equal(result?.isError, true, '剩余时间低于作答预留后不该再跑工具')
  assert.match(String(result?.content), /时间预算已用尽/)

  ctx.emit('agent/status', AGENT, 'idle')
})

