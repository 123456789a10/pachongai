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
  assert.match(text, /如实说明缺口/)
})

test('材料不足时也要求给出最终回复', async () => {
  const { ctx, prompt } = await setup({ totalMs: 180_000, warnMs: 70_000 })
  rewind(ctx, 120_000)
  assert.match(prompt(), /必须给出最终回复/)
})

test('硬时限后拒绝新工具调用，回执说明不要再调工具', async () => {
  const { ctx } = await setup({ totalMs: 180_000, warnMs: 70_000, stopToolsMs: 45_000 })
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
  const { ctx } = await setup({ totalMs: 180_000, warnMs: 70_000, stopToolsMs: 45_000 })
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
  const { ctx } = await setup({ totalMs: 180_000, warnMs: 70_000, stopToolsMs: 45_000 })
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
  const { ctx } = await setup({ totalMs: 180_000, warnMs: 70_000, stopToolsMs: 45_000 })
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
  const budget = ctx.get('taskBudget') as { remaining(): number | undefined } | undefined
  assert.ok(budget, 'task-budget 应提供 taskBudget 服务')
  assert.equal(budget.remaining(), undefined, '未开始时没有剩余时间')

  rewind(ctx, 60_000)
  assert.ok(Math.abs((budget.remaining() ?? 0) - 120_000) < 1_000, `实际 ${budget.remaining()}`)

  ctx.emit('agent/status', AGENT, 'idle')
  assert.equal(budget.remaining(), undefined, '一轮结束后清空')
})
