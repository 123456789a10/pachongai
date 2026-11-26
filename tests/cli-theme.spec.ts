import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  box,
  boxBottom,
  boxLine,
  boxTop,
  displayWidth,
  inputClose,
  inputCollapse,
  inputOpen,
  replyWidth,
  stripAnsi,
  truncateWidth,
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

test('输入区上下边框铺满终端宽度', () => {
  const expected = process.stdout.columns || replyWidth()
  assert.equal(displayWidth(stripAnsi(inputOpen())), expected)
  assert.equal(displayWidth(stripAnsi(inputClose())), expected)
})

test('版心与输入区宽度随终端列数变化', () => {
  const columns = process.stdout.columns
  try {
    Object.defineProperty(process.stdout, 'columns', { value: 60, configurable: true })
    assert.equal(replyWidth(), 58)
    assert.equal(displayWidth(stripAnsi(inputOpen())), 60)

    Object.defineProperty(process.stdout, 'columns', { value: 140, configurable: true })
    assert.equal(replyWidth(), 100)
    assert.equal(displayWidth(stripAnsi(inputOpen())), 140)
  } finally {
    Object.defineProperty(process.stdout, 'columns', { value: columns, configurable: true })
  }
})

test('提交后输入框折叠成一行普通消息', () => {
  const columns = process.stdout.columns
  try {
    Object.defineProperty(process.stdout, 'columns', { value: 60, configurable: true })

    const short = inputCollapse('你好')
    assert.ok(short.startsWith('\r\u001b[2A\r\u001b[J'))
    assert.equal(stripAnsi(short).split('\u001b[J')[1], '› 你好\n\n')

    // 提示符占 2 列，30 个汉字占 60 列，超过 60 列后输入占两行，需上移三行
    const wrapped = inputCollapse('中'.repeat(30))
    assert.ok(wrapped.startsWith('\r\u001b[3A\r\u001b[J'))
  } finally {
    Object.defineProperty(process.stdout, 'columns', { value: columns, configurable: true })
  }
})

test('空输入只清掉输入框', () => {
  assert.equal(inputCollapse('   '), '\r\u001b[2A\r\u001b[J')
})

test('truncateWidth 不把 ANSI 转义算进宽度', () => {
  const text = '\u001b[32mabcdefghij\u001b[0m'
  const cut = truncateWidth(text, 5)
  assert.equal(displayWidth(stripAnsi(cut)), 5)
  assert.ok(cut.endsWith('…'))
  assert.ok(cut.includes('\u001b[0m'))
})

test('box 的每一行可见宽度一致', () => {
  const width = replyWidth()
  const lines = box('标题', ['中文内容', 'second line']).split('\n')
  assert.equal(lines.length, 4)
  for (const line of lines) assert.equal(displayWidth(stripAnsi(line)), width)
})

test('boxTop 的附注靠右，放不下时丢弃', () => {
  const width = 40
  const top = boxTop('标题', width, 'deepseek-chat')
  assert.equal(displayWidth(stripAnsi(top)), width)
  assert.ok(stripAnsi(top).includes('deepseek-chat'))
  assert.ok(stripAnsi(top).endsWith('╮'))

  const narrow = boxTop('标题', 20, '一个很长很长很长很长的附注')
  assert.equal(displayWidth(stripAnsi(narrow)), 20)
  assert.ok(!stripAnsi(narrow).includes('附注'))
})

test('boxBottom 的附注靠右且不超宽', () => {
  const width = 40
  const bottom = boxBottom('2 步 · 1 个工具', width)
  assert.equal(displayWidth(stripAnsi(bottom)), width)
  assert.ok(stripAnsi(bottom).includes('1 个工具'))
  assert.ok(stripAnsi(bottom).endsWith('─╯'))
})

test('boxLine 超宽内容被截断到版心内', () => {
  const width = 32
  const line = boxLine(`https://example.com/${'x'.repeat(80)}`, width)
  assert.equal(displayWidth(stripAnsi(line)), width)
  assert.ok(stripAnsi(line).endsWith(' │'))
})
