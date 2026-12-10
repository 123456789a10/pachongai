/**
 * agent 循环冒烟测试：用假模型适配器驱动一次完整的 turn。
 *
 * 不访问网络、不需要 API key：假适配器第一轮发起 `read` 工具调用，第二轮看到
 * 工具结果后输出文本。断言会话日志按 turn/step 顺序记录了全部事实。
 */

import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { Context } from '@deepseek-ai/cordis'
import SessionStore from '@coridis/session'
import ToolRegistry from '@coridis/tools'
import SystemPrompt from '@coridis/system-prompt'
import LlmRuntime, { type LlmAdapter } from '@coridis/llm'
import AgentRegistry from '@coridis/agent'
import AgentLoop from '@coridis/agent-loop'
import LocalFileSystem from '@coridis/fs-local'
import * as toolFs from '@coridis/tool-fs'

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const fake: LlmAdapter = {
  provider: 'fake',
  async *stream(request) {
    const seenTool = request.messages.some((message) => message.role === 'tool')
    if (!seenTool) {
      yield { type: 'tool-call', call: { id: 'call-1', name: 'read', arguments: { path: 'package.json', limit: 3 } } }
      yield { type: 'finish', reason: 'tool-calls' }
      return
    }
    yield { type: 'text-delta', text: '读完了。' }
    yield { type: 'usage', inputTokens: 10, outputTokens: 2 }
    yield { type: 'finish', reason: 'stop' }
  },
}

test('一次 turn：工具调用 -> 工具结果 -> 最终回复', async () => {
  const ctx = new Context()
  await ctx.plugin(SessionStore, {})
  await ctx.plugin(ToolRegistry, {})
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(LlmRuntime, {})
  await ctx.plugin(AgentRegistry, {})
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(LocalFileSystem as never, { cwd: PROJECT_ROOT })
  await ctx.plugin(toolFs as never, {})

  ctx.llm.registerAdapter(fake)

  const session = ctx.sessions.create()
  const agent = await ctx.agents.create({ sessionId: session.id, provider: 'fake', model: 'fake' })
  await agent.send('看一下 package.json 的前三行')

  const types = session.events.map((event) => event.type)
  assert.deepEqual(types, [
    'turn/start',
    'user/message',
    'step/start',
    'assistant/message',
    'tool/result',
    'step/end',
    'step/start',
    'assistant/message',
    'step/end',
    'turn/end',
  ])

  const toolResult = session.events.find((event) => event.type === 'tool/result')
  const data = toolResult?.data as { content: string; isError: boolean }
  assert.equal(data.isError, false)
  assert.match(data.content, /coridis/)

  const last = [...session.events].reverse().find((event) => event.type === 'assistant/message')
  assert.equal((last?.data as { text: string }).text, '读完了。')
})

test('工具失败不会终止 turn', async () => {
  const ctx = new Context()
  await ctx.plugin(SessionStore, {})
  await ctx.plugin(ToolRegistry, {})
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(LlmRuntime, {})
  await ctx.plugin(AgentRegistry, {})
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(LocalFileSystem as never, { cwd: PROJECT_ROOT })
  await ctx.plugin(toolFs as never, {})

  const failing: LlmAdapter = {
    provider: 'fake',
    async *stream(request) {
      const seenTool = request.messages.some((message) => message.role === 'tool')
      if (!seenTool) {
        yield { type: 'tool-call', call: { id: 'c1', name: 'read', arguments: { path: 'no-such-file.txt' } } }
        yield { type: 'finish', reason: 'tool-calls' }
        return
      }
      yield { type: 'text-delta', text: '文件不存在，已如实说明。' }
      yield { type: 'finish', reason: 'stop' }
    },
  }
  ctx.llm.registerAdapter(failing)

  const session = ctx.sessions.create()
  const agent = await ctx.agents.create({ sessionId: session.id, provider: 'fake', model: 'fake' })
  await agent.send('读一个不存在的文件')

  const result = session.events.find((event) => event.type === 'tool/result')
  assert.equal((result?.data as { isError: boolean }).isError, true)
  assert.equal(agent.status, 'idle')
})

test('模型无限发起工具调用时由 maxSteps 中止', async () => {
  const ctx = new Context()
  await ctx.plugin(SessionStore, {})
  await ctx.plugin(ToolRegistry, {})
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(LlmRuntime, {})
  await ctx.plugin(AgentRegistry, {})
  await ctx.plugin(AgentLoop, { maxSteps: 3 })
  await ctx.plugin(LocalFileSystem as never, { cwd: PROJECT_ROOT })
  await ctx.plugin(toolFs as never, {})

  const loopy: LlmAdapter = {
    provider: 'fake',
    async *stream() {
      yield { type: 'tool-call', call: { id: 'c', name: 'read', arguments: { path: 'package.json', limit: 1 } } }
      yield { type: 'finish', reason: 'tool-calls' }
    },
  }
  ctx.llm.registerAdapter(loopy)

  const session = ctx.sessions.create()
  const agent = await ctx.agents.create({ sessionId: session.id, provider: 'fake', model: 'fake' })
  await assert.rejects(() => agent.send('一直读文件'), /最大步数/)

  const error = session.events.find((event) => event.type === 'turn/error')
  assert.equal((error?.data as { reason: string }).reason, 'max-steps')
  assert.equal(agent.status, 'failed')
})

test('带图片的输入：会话日志同时记下 text 与 parts，模型侧收到内容块', async () => {
  const ctx = new Context()
  await ctx.plugin(SessionStore, {})
  await ctx.plugin(ToolRegistry, {})
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(LlmRuntime, {})
  await ctx.plugin(AgentRegistry, {})
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(LocalFileSystem as never, { cwd: PROJECT_ROOT })
  await ctx.plugin(toolFs as never, {})

  const seen: unknown[] = []
  const vision: LlmAdapter = {
    provider: 'fake',
    async *stream(request) {
      for (const message of request.messages) seen.push(message.content)
      yield { type: 'text-delta', text: '是一张红色的图。' }
      yield { type: 'finish', reason: 'stop' }
    },
  }
  ctx.llm.registerAdapter(vision)

  const session = ctx.sessions.create()
  const agent = await ctx.agents.create({ sessionId: session.id, provider: 'fake', model: 'fake' })
  await agent.send([
    { type: 'text', text: '这张图是什么颜色' },
    { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
  ])

  const event = session.events.find((item) => item.type === 'user/message')
  const data = event?.data as { text: string; parts: readonly unknown[] }
  assert.equal(data.text, '这张图是什么颜色')
  assert.equal(data.parts.length, 2)

  // 模型收到的是内容块，不是被拍平的字符串
  const user = seen.find((content) => Array.isArray(content)) as readonly Record<string, unknown>[]
  assert.deepEqual(user, [
    { type: 'text', text: '这张图是什么颜色' },
    { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
  ])
})
