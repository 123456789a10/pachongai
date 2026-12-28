/**
 * 终端侧多模态的两个拼接点：输入组装与提示词能力段。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildInput } from '../apps/cli/src/index.ts'
import { CAPABILITY_ORDER, TERMINAL_CAPABILITIES } from '../apps/cli/src/capabilities.ts'

test('没有图片时输入仍是字符串', () => {
  assert.equal(buildInput('看一下这个页面', []), '看一下这个页面')
})

test('有图片时文字在前、图片随后，顺序与附件一致', () => {
  const input = buildInput('这是什么', [
    { mediaType: 'image/png', data: 'AAAA' },
    { mediaType: 'image/jpeg', data: 'BBBB' },
  ])
  assert.ok(Array.isArray(input))
  assert.deepEqual(input[0], { type: 'text', text: '这是什么' })
  assert.deepEqual(input[1], { type: 'image', mediaType: 'image/png', data: 'AAAA' })
  assert.deepEqual(input[2], { type: 'image', mediaType: 'image/jpeg', data: 'BBBB' })
})

test('能力段说明能看图但不能显示图，并给出引用方式', () => {
  assert.match(TERMINAL_CAPABILITIES, /看懂用户附上的图片/)
  assert.match(TERMINAL_CAPABILITIES, /无法显示任何图片/)
  assert.match(TERMINAL_CAPABILITIES, /不要声称「图片已生成/)
  assert.match(TERMINAL_CAPABILITIES, /!\[简短说明\]\(https:/)
  assert.match(TERMINAL_CAPABILITIES, /第一行直接写出你的唯一答案/)
  assert.match(TERMINAL_CAPABILITIES, /不要把「我没能核实/)
  // 排在工具经验段（100）之前，模型先看到界面约束
  assert.ok(CAPABILITY_ORDER < 100)
})
