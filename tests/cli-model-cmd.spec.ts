import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseModelCommand } from '../apps/cli/src/index.ts'

test('/model 不带参数时返回 undefined（用于列出可用项）', () => {
  assert.equal(parseModelCommand('/model'), undefined)
  assert.equal(parseModelCommand('/model  '), undefined)
})

test('/model 只给 provider 时不算完整', () => {
  assert.equal(parseModelCommand('/model doubao'), undefined)
})

test('/model provider model 解析出两项', () => {
  assert.deepEqual(parseModelCommand('/model doubao doubao-seed-2-1-pro-260915'), {
    provider: 'doubao',
    model: 'doubao-seed-2-1-pro-260915',
  })
})

test('多余空白被忽略', () => {
  assert.deepEqual(parseModelCommand('/model   deepseek    deepseek-flash  '), {
    provider: 'deepseek',
    model: 'deepseek-flash',
  })
})

test('非 /model 开头一律返回 undefined', () => {
  assert.equal(parseModelCommand('/help'), undefined)
  assert.equal(parseModelCommand('帮我抓一下'), undefined)
})
