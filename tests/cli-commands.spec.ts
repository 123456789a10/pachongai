import assert from 'node:assert/strict'
import { test } from 'node:test'

import { COMMANDS, formatCommandHints, fuzzyScore, matchCommands } from '../apps/cli/src/commands.js'
import { stripAnsi } from '../apps/cli/src/theme.js'

test('空输入不匹配任何命令', () => {
  assert.deepEqual(matchCommands(''), [])
  assert.deepEqual(matchCommands('   '), [])
})

test('普通文本不触发命令提示', () => {
  assert.deepEqual(matchCommands('hello'), [])
  assert.deepEqual(matchCommands('/model pro'), [])
})

test('单独的斜杠列出全部命令', () => {
  const names = matchCommands('/').map((item) => item.name)
  assert.deepEqual(names, COMMANDS.map((item) => item.name))
})

test('前缀收窄到单条命令', () => {
  assert.deepEqual(matchCommands('/his').map((item) => item.name), ['/history'])
  assert.deepEqual(matchCommands('/hel').map((item) => item.name), ['/help'])
  assert.deepEqual(matchCommands('/mo').map((item) => item.name), ['/model'])
})

test('模糊匹配允许字符间断开', () => {
  assert.equal(fuzzyScore('/hs', '/history') !== undefined, true)
  assert.deepEqual(matchCommands('/hs').map((item) => item.name), ['/history'])
})

test('匹配不上的字符返回空', () => {
  assert.equal(fuzzyScore('/zz', '/history'), undefined)
  assert.deepEqual(matchCommands('/zz'), [])
})

test('连续命中比分散命中排得靠前', () => {
  const tight = fuzzyScore('/abc', '/abcx')!
  const loose = fuzzyScore('/abc', '/axbxc')!
  assert.ok(tight < loose)
})

test('提示行命令名对齐，且不超过给定宽度', () => {
  const lines = formatCommandHints(matchCommands('/'), 60)
  assert.equal(lines.length, COMMANDS.length)
  const plain = lines.map((line) => stripAnsi(line))
  const start = plain.map((line) => line.indexOf('/'))
  assert.equal(new Set(start).size, 1)
  for (const line of plain) assert.ok(line.length <= 60)
})

test('空列表不产生提示行', () => {
  assert.deepEqual(formatCommandHints([], 60), [])
})

test('选中项带 ❯ 前缀，其余行缩进对齐', () => {
  const lines = formatCommandHints(matchCommands('/h'), 60, 1).map((line) => stripAnsi(line))
  assert.ok(lines[1]!.startsWith('❯ /history'))
  assert.ok(lines[0]!.startsWith('  /help'))
  // 命令名仍在同一列：前缀与缩进都是两列
  assert.equal(lines[0]!.indexOf('/'), lines[1]!.indexOf('/'))
})

test('未指定选中项时所有行都不带标记', () => {
  const lines = formatCommandHints(matchCommands('/h'), 60)
  for (const line of lines) assert.ok(!stripAnsi(line).includes('❯'))
})
