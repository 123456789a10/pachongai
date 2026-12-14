import assert from 'node:assert/strict'
import { test } from 'node:test'

import { failureDelivery, lastSubstantiveText } from '../apps/cli/src/answer.ts'

test('取最后一次真正写了正文的回复，跳过只调工具的那一步', () => {
  const events = [
    { type: 'turn/start' },
    { type: 'assistant/message', data: { text: '先查一下。' } },
    { type: 'assistant/message', data: { text: '  \n' } },
    { type: 'assistant/message', data: { text: '查到了：42' } },
    { type: 'assistant/message', data: { text: '' } },
  ]
  assert.equal(lastSubstantiveText(events, 0), '查到了：42')
})

test('只看本轮起点之后的事件', () => {
  const events = [
    { type: 'assistant/message', data: { text: '上一轮的回答' } },
    { type: 'turn/start' },
  ]
  assert.equal(lastSubstantiveText(events, 1), '')
})

test('本轮没有任何正文时返回空串', () => {
  assert.equal(lastSubstantiveText([{ type: 'tool/result', data: {} }], 0), '')
})

test('已有正文时交卷并保持退出码 0', () => {
  const delivery = failureDelivery('达到最大步数 32', ' 前半段答案 ')
  assert.equal(delivery.exitCode, 0)
  assert.equal(delivery.out, '前半段答案')
  assert.match(delivery.note, /^\[失败\] 达到最大步数 32/)
  assert.match(delivery.note, /已交回本轮已生成的正文/)
})

test('没有正文时只报失败并返回非零', () => {
  for (const partial of [undefined, '', '   ']) {
    const delivery = failureDelivery('链路中断', partial)
    assert.equal(delivery.exitCode, 1)
    assert.equal(delivery.out, '[失败] 链路中断')
    assert.equal(delivery.note, '')
  }
})
