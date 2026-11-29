import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Session from '@coridis/session'
import Tools from '@coridis/tools'
import SystemPrompt from '@coridis/system-prompt'
import AgentRegistry from '@coridis/agent'
import Llm from '@coridis/llm'
import AgentLoop from '@coridis/agent-loop'

/** 一个永不主动返回的适配器：只有收到 abort 才会结束。 */
function hangingAdapter(started) {
  return {
    provider: 'hang',
    stream(request, signal) {
      started.count += 1
      return (async function* () {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 30_000)
          signal.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(new Error('aborted by test'))
          })
        })
        yield { type: 'text-delta', text: 'never' }
      })()
    },
  }
}

test('cancel() 能中止进行中的 turn', async () => {
  const started = { count: 0 }
  const ctx = new Context()
  await ctx.plugin(Session)
  await ctx.plugin(Tools)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(Llm, { defaultProvider: 'hang' })
  ctx.llm.registerAdapter(hangingAdapter(started))
  await ctx.plugin(AgentLoop, { maxSteps: 3, defaultModel: 'fake' })

  const session = ctx.sessions.create()
  const turn = ctx.agentLoop.submit(session.id, '你好')
  turn.catch(() => undefined)

  // 等 turn 真正开始，再取到 agent
  for (let i = 0; i < 40 && started.count === 0; i += 1) await new Promise((r) => setTimeout(r, 10))
  assert.equal(started.count, 1, 'turn 没有真正启动')

  const agent = ctx.agents.findBySession(session.id)
  assert.ok(agent, '找不到 agent')

  agent.cancel()
  await assert.rejects(turn, /abort/i)
  assert.equal(agent.status, 'failed')
})

test('取消后事件日志仍记录了 turn/start', async () => {
  const started = { count: 0 }
  const ctx = new Context()
  await ctx.plugin(Session)
  await ctx.plugin(Tools)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(Llm, { defaultProvider: 'hang' })
  ctx.llm.registerAdapter(hangingAdapter(started))
  await ctx.plugin(AgentLoop, { maxSteps: 3, defaultModel: 'fake' })

  const session = ctx.sessions.create()
  const turn = ctx.agentLoop.submit(session.id, '你好')
  turn.catch(() => undefined)
  for (let i = 0; i < 40 && started.count === 0; i += 1) await new Promise((r) => setTimeout(r, 10))
  ctx.agents.findBySession(session.id)?.cancel()
  await assert.rejects(turn)

  const types = session.events.map((event) => event.type)
  assert.ok(types.includes('turn/start'), '缺少 turn/start')
  assert.ok(types.includes('user/message'), '缺少 user/message')
  // 被中断时不产生 assistant/message，可复现性依赖日志本身
  assert.ok(!types.includes('turn/end'), '被中断的 turn 不应写 turn/end')
})

/**
 * 内核 `LoopAgent.send()` 把每轮串在一条 promise 链上且失败后不清理，
 * 失败一次后同会话的 submit 只会重放旧错误。启动器为此把失败句柄移出注册表；
 * 这里锁住「移出之后能真正再发一次请求」这一行为。
 */
test('取消一轮之后，同会话换新句柄还能继续对话', async () => {
  const started = { count: 0, texts: [] as string[] }
  const ctx = new Context()
  await ctx.plugin(Session)
  await ctx.plugin(Tools)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(Llm, { defaultProvider: 'switch' })
  ctx.llm.registerAdapter({
    provider: 'switch',
    async *stream(request, signal) {
      started.count += 1
      started.texts.push(String(request.messages.at(-1)?.content))
      if (started.count === 1) {
        await new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('第一次被取消')))
        })
      }
      yield { type: 'text-delta', text: '第二轮的回复' }
      yield { type: 'finish', reason: 'stop' }
    },
  })
  await ctx.plugin(AgentLoop, { maxSteps: 3, defaultModel: 'fake' })

  const session = ctx.sessions.create()
  const first = ctx.agentLoop.submit(session.id, '第一轮')
  first.catch(() => undefined)
  for (let i = 0; i < 40 && started.count === 0; i += 1) await new Promise((r) => setTimeout(r, 10))
  const failed = ctx.agents.findBySession(session.id)!
  failed.cancel()
  await assert.rejects(first)
  assert.equal(failed.status, 'failed')

  // 启动器在下次提交前做的正是这一步：把失败句柄移出注册表。
  const registry = ctx.agents as unknown as { agents: Map<string, unknown> }
  registry.agents.delete(failed.id)

  await ctx.agentLoop.submit(session.id, '第二轮')
  assert.equal(started.count, 2, '第二轮应当真的发起新请求，而不是重放旧错误')
  assert.deepEqual(started.texts, ['第一轮', '第二轮'])
  const texts = session.events
    .filter((event) => event.type === 'assistant/message')
    .map((event) => (event.data as { text: string }).text)
  assert.deepEqual(texts, ['第二轮的回复'])
})
