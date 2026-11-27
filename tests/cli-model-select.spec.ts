import { test } from 'node:test'
import assert from 'node:assert/strict'
import { catalogEntries, parseModelSelection, MODEL_CATALOG } from '../apps/cli/src/index.ts'

const ENTRIES = catalogEntries(['deepseek', 'doubao'])

test('清单按 provider 顺序拍平', () => {
  assert.equal(ENTRIES.length, MODEL_CATALOG['deepseek']!.length + MODEL_CATALOG['doubao']!.length)
  assert.deepEqual(ENTRIES[0], { provider: 'deepseek', model: 'deepseek-flash' })
  assert.deepEqual(ENTRIES[2], { provider: 'doubao', model: 'doubao-seed-2-1-pro-260915' })
})

test('未知 provider 不产生条目', () => {
  assert.deepEqual(catalogEntries(['someone']), [])
})

test('中转 provider 的模型可以按编号选择', () => {
  const entries = catalogEntries(['anthropic'])
  assert.deepEqual(entries[0], { provider: 'anthropic', model: 'deepseek-v4.1-flash' })
  assert.equal(entries.length, MODEL_CATALOG['anthropic']!.length)
})

test('中转清单与中转支持的四个模型一致', () => {
  assert.deepEqual(MODEL_CATALOG['anthropic'], [
    'deepseek-v4.1-flash',
    'deepseek-v4-pro',
    'glm-5.3',
    'kimi-k3.1-pro',
  ])
})

test('/model <编号> 按序号选中', () => {
  assert.deepEqual(parseModelSelection('/model 2', ENTRIES), { provider: 'deepseek', model: 'deepseek-v4-pro' })
  assert.deepEqual(parseModelSelection('/model 3', ENTRIES), {
    provider: 'doubao',
    model: 'doubao-seed-2-1-pro-260915',
  })
})

test('编号越界或非数字时返回 undefined', () => {
  assert.equal(parseModelSelection('/model 9', ENTRIES), undefined)
  assert.equal(parseModelSelection('/model 0', ENTRIES), undefined)
})

test('/model <provider> <model> 直接指定仍然可用', () => {
  assert.deepEqual(parseModelSelection('/model doubao ep-2024', ENTRIES), {
    provider: 'doubao',
    model: 'ep-2024',
  })
})

test('只有 /model 时返回 undefined，由调用方打印清单', () => {
  assert.equal(parseModelSelection('/model', ENTRIES), undefined)
})

test('非 /model 命令一律 undefined', () => {
  assert.equal(parseModelSelection('/help', ENTRIES), undefined)
  assert.equal(parseModelSelection('你好', ENTRIES), undefined)
})
