import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  box,
  displayWidth,
  frameWidth,
  inputClose,
  inputOpen,
  replyWidth,
  stripAnsi,
  wrapText,
} from '../apps/cli/src/theme.ts'

test('显示宽度按 CJK 计算', () => {
  assert.equal(displayWidth('abc'), 3)
  assert.equal(displayWidth('中文'), 4)
})

test('wrapText 按显示宽度折行，并优先在空格处断开', () => {
  assert.deepEqual(wrapText('abcdef', 3), ['abc', 'def'])
  assert.deepEqual(wrapText('ab cd', 3), ['ab', 'cd'])
  assert.deepEqual(wrapText('中文中文', 4), ['中文', '中文'])
  assert.deepEqual(wrapText('第一行\n第二行', 8), ['第一行', '第二行'])
})

test('wrapText 忽略 ANSI 转义宽度，并在换行处补 reset', () => {
  const lines = wrapText('\u001b[1mabcdef\u001b[0m', 3)
  assert.deepEqual(lines.map((line) => stripAnsi(line)), ['abc', 'def'])
})

test('对话区比横幅宽', () => {
  assert.ok(replyWidth() > frameWidth())
})

test('输入区上下边框与对话区同宽', () => {
  assert.equal(displayWidth(stripAnsi(inputOpen())), replyWidth())
  assert.equal(displayWidth(stripAnsi(inputClose())), replyWidth())
})

test('box 的每一行可见宽度一致', () => {
  const width = frameWidth()
  const lines = box('标题', ['中文内容', 'second line']).split('\n')
  assert.equal(lines.length, 4)
  for (const line of lines) assert.equal(displayWidth(stripAnsi(line)), width)
})
