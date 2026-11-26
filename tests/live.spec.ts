/**
 * 真实模型联调：注入真正的 DeepSeek 适配器，跑一次带工具调用的对话。
 *
 * 需要 `DEEPSEEK_API_KEY`；没有时整条用例跳过，不污染常规测试。
 *
 * ```sh
 * node --env-file=.env --test tests/live.spec.ts
 * ```
 */

import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { Context } from '@deepseek-ai/cordis'
import SessionStore from '@coridis/session'
import ToolRegistry from '@coridis/tools'
import SystemPrompt from '@coridis/system-prompt'
import LlmRuntime from '@coridis/llm'
import AgentRegistry from '@coridis/agent'
import AgentLoop from '@coridis/agent-loop'
import LocalFileSystem from '@coridis/fs-local'
import * as toolFs from '@coridis/tool-fs'
import * as deepseek from '@coridis/llm-deepseek'

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MODEL = process.env.DEEPSEEK_MODEL ?? 'deepseek-flash'
const enabled = Boolean(process.env.DEEPSEEK_API_KEY)

test('真实 DeepSeek：工具调用 + 最终回答', { skip: enabled ? false : '未配置 DEEPSEEK_API_KEY', timeout: 120_000 }, async () => {
  const ctx = new Context()
  await ctx.plugin(SessionStore, {})
  await ctx.plugin(ToolRegistry, {})
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(LlmRuntime, {})
  await ctx.plugin(AgentRegistry, {})
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(LocalFileSystem as never, { cwd: PROJECT_ROOT })
  await ctx.plugin(toolFs as never, {})
  await ctx.plugin(deepseek as never, {})

  assert.deepEqual(ctx.llm.listAdapters(), ['deepseek'])

  const session = ctx.sessions.create()
  const agent = await ctx.agents.create({ sessionId: session.id, provider: 'deepseek', model: MODEL })
  await agent.send('读一下 package.json，然后告诉我这个项目的名字和包管理器版本。')

  const types = session.events.map((event) => event.type)
  const toolResults = session.events.filter((event) => event.type === 'tool/result')
  const last = [...session.events].reverse().find((event) => event.type === 'assistant/message')
  const text = (last?.data as { text: string } | undefined)?.text ?? ''

  console.log('事件序列：', types.join(' → '))
  console.log('工具调用次数：', toolResults.length)
  console.log('最终回答：', text.slice(0, 300))

  assert.ok(toolResults.length >= 1, '模型应当至少调用一次工具')
  assert.equal((toolResults[0]?.data as { isError: boolean }).isError, false)
  assert.ok(text.length > 0, '最终回答不应为空')
  assert.match(text, /coridis|pnpm|10\.15/i)
  assert.equal(agent.status, 'idle')
})
