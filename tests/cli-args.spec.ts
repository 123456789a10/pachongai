import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseArgs } from '../apps/cli/src/index.ts'

test('无参数进入交互模式', () => {
  const options = parseArgs([])
  assert.equal(options.command, 'chat')
  assert.equal(options.message, undefined)
})

test('prompt 子命令把后续词拼成任务', () => {
  const options = parseArgs(['prompt', '抓', '一下', '新闻'])
  assert.equal(options.command, 'prompt')
  assert.equal(options.message, '抓 一下 新闻')
})

test('prompt 缺内容时 message 为 undefined，由 main 报用法', () => {
  const options = parseArgs(['prompt'])
  assert.equal(options.command, 'prompt')
  assert.equal(options.message, undefined)
})

test('chat 子命令可带首轮消息', () => {
  const options = parseArgs(['chat', '你好'])
  assert.equal(options.command, 'chat')
  assert.equal(options.message, '你好')
})

test('旧用法 dsh "一句话" 等价于 prompt', () => {
  const options = parseArgs(['帮我抓一下'])
  assert.equal(options.command, 'prompt')
  assert.equal(options.message, '帮我抓一下')
})

test('--profile 的值不会被当成消息（回归）', () => {
  const options = parseArgs(['--profile', 'dev'])
  assert.equal(options.command, 'chat')
  assert.equal(options.message, undefined)
  assert.equal(options.profile, 'dev')
})

test('--patch 可重复且不污染消息', () => {
  const options = parseArgs(['--patch', 'a.yml', '--patch=b.yml', 'prompt', '做事'])
  assert.deepEqual(options.patches, ['a.yml', 'b.yml'])
  assert.equal(options.message, '做事')
})

test('--dump-config 与 --help 是独立的开关', () => {
  assert.equal(parseArgs(['--dump-config']).dumpConfig, true)
  assert.equal(parseArgs(['-h']).help, true)
  assert.equal(parseArgs(['--help']).help, true)
})

test('--message 直接指定内容', () => {
  assert.equal(parseArgs(['--message', '直接说']).message, '直接说')
  assert.equal(parseArgs(['--message=直接说']).message, '直接说')
})

test("--trace 在非交互模式下开启轨迹输出", () => {
  const options = parseArgs(["prompt", "做事", "--trace"])
  assert.equal(options.trace, true)
  assert.equal(options.command, "prompt")
  assert.equal(parseArgs([]).trace, false)
})
