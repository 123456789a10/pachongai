import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripAnsi, displayWidth } from '../apps/cli/src/theme.ts'
import {
  clampSelection,
  initialSelection,
  menuCapacity,
  menuLines,
  menuWindow,
  moveSelection,
  selectMenu,
} from '../apps/cli/src/select.ts'

const ITEMS = Array.from({ length: 12 }, (_, index) => ({
  label: `模型 ${index + 1}`,
  value: index,
  note: index === 2 ? '当前' : '',
}))

test('选中项夹紧并在边界循环', () => {
  assert.equal(clampSelection(-3, 4), 0)
  assert.equal(clampSelection(9, 4), 3)
  assert.equal(initialSelection(4), 0)
  assert.equal(initialSelection(4, 2), 2)
  assert.equal(initialSelection(4, 99), 3)
  assert.equal(initialSelection(0), -1)

  assert.equal(moveSelection(0, -1, 4), 3)
  assert.equal(moveSelection(3, 1, 4), 0)
})

test('窗口跟随选中项移动', () => {
  assert.deepEqual(menuWindow(12, 0, 5), { start: 0, end: 5 })
  assert.deepEqual(menuWindow(12, 11, 5), { start: 7, end: 12 })
  assert.deepEqual(menuWindow(3, 1, 10), { start: 0, end: 3 })
})

test('菜单渲染选中项、附注与窗口提示', () => {
  const lines = menuLines({ title: '模型', items: ITEMS, width: 60 }, 2)
  const text = stripAnsi(lines.join('\n'))

  assert.match(text, /❯ 模型 3/)
  assert.match(text, /当前/)
  assert.match(text, /↑\/↓ 选择 · Enter 确认/)
  assert.match(text, /Esc 取消/)
  // 选中标记只出现一次
  assert.equal(lines.filter((line) => line.includes('❯')).length, 1)
  // 除最后一行操作提示外，每行都与版心等宽
  for (const line of lines.slice(0, -1)) assert.equal(displayWidth(stripAnsi(line)), 60)
})

test('超过可见高度时只渲染窗口，并标出总数', () => {
  const lines = menuLines({ title: '历史', items: ITEMS, maxVisible: 5, width: 50 }, 10)
  const text = stripAnsi(lines.join('\n'))

  assert.match(text, /模型 8/)
  assert.match(text, /模型 12/)
  assert.ok(!text.includes('模型 1 '), '窗口外的第一项不应出现')
  assert.match(text, /共 12 项，当前 11\/12/)
})

test('菜单不超过终端高度，避免重绘留下残影', () => {
  assert.equal(menuCapacity(12), 4)
  assert.equal(menuCapacity(undefined), 16)
  assert.equal(menuCapacity(0), 16)

  // 12 行终端：即使 maxVisible 给到 10，也只能画 4 项，整屏仍放得下
  const lines = menuLines({ title: '历史', items: ITEMS, maxVisible: 10, rows: 12, width: 50 }, 10)
  assert.equal(lines.length, 4 + 4)
  assert.match(stripAnsi(lines.join('\n')), /共 12 项，当前 11\/12/)

  for (const rows of [10, 12, 24, 40]) {
    const needed = menuLines({ title: '历史', items: ITEMS, maxVisible: 10, rows, width: 50 }, 10).length
    assert.ok(needed <= rows, `${rows} 行终端画了 ${needed} 行`)
  }
})

test('空列表给出可读提示', () => {
  const lines = menuLines({ title: '空', items: [], width: 40 }, 0)
  assert.match(stripAnsi(lines.join('\n')), /没有可选项/)
  for (const line of lines.slice(0, -1)) assert.equal(displayWidth(stripAnsi(line)), 40)
})

test('空菜单直接返回 undefined', async () => {
  assert.equal(await selectMenu({ title: '空', items: [] }), undefined)
})
