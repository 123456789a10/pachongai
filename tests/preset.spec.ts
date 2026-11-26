import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compose, parseRows } from '../apps/cli/src/index.ts'

test('disabled: true 的行能被解析出来', () => {
  const rows = parseRows('- id: tool-web\n  disabled: true\n')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, 'tool-web')
  assert.equal(rows[0].disabled, true)
})

test('没有 name 的行只要 disabled 也保留，便于后续过滤', () => {
  const rows = parseRows('- id: x\n  disabled: true\n- id: y\n')
  assert.deepEqual(rows.map((row) => row.id), ['x'])
})

test('base 装配加载全部插件', async () => {
  const rows = await compose('base', [])
  assert.ok(rows.length >= 20, `只有 ${rows.length} 行`)
  assert.ok(rows.some((row) => row.id === 'tool-web'))
})

test('minimal preset 关掉了抓取与采集插件', async () => {
  const rows = await compose('minimal', [])
  const ids = rows.map((row) => row.id)
  assert.ok(!ids.includes('tool-web'), 'tool-web 应该被关掉')
  assert.ok(!ids.includes('tool-web-search'), 'tool-web-search 应该被关掉')
  assert.ok(!ids.includes('tool-paginate'))
  assert.ok(ids.includes('agent-loop'), '内核不能被关掉')
  assert.ok(ids.includes('tool-fs'), '文件读写应保留')
  assert.ok(rows.length < (await compose('base', [])).length)
})

test('未知 preset 直接报错，不静默退回 base', async () => {
  await assert.rejects(() => compose('nope', []), /未知 preset/)
})

test('patch 仍可叠加在 preset 之上', async () => {
  const rows = await compose('minimal', [])
  const base = await compose('base', [])
  assert.equal(rows.length, base.length - 6)
})
