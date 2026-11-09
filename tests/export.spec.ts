import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Tools from '@coridis/tools'
import LocalFs from '@coridis/fs-local'
import * as ExportPkg from '@coridis/tool-export'

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'coridis-export-'))
  const ctx = new Context()
  await ctx.plugin(Tools)
  await ctx.plugin(LocalFs, { cwd: dir })
  ExportPkg.apply(ctx, {})
  return { ctx, dir }
}

function call(ctx, args) {
  return ctx.tools.execute([{ id: 'c1', name: 'export_rows', arguments: args }])
}

test('CSV：带 BOM，逗号与引号按 RFC 4180 转义', async () => {
  const { ctx, dir } = await setup()
  const [result] = await call(ctx, {
    rows: [
      { a: 'x,y', b: 'he said "hi"' },
      { a: 1, b: 2 },
    ],
    path: 'out.csv',
  })
  assert.equal(result?.isError, undefined, result?.content)

  const text = await readFile(join(dir, 'out.csv'), 'utf8')
  assert.ok(text.startsWith('\ufeff'), '缺少 UTF-8 BOM')
  assert.ok(text.includes('"x,y"'), '逗号未加引号')
  assert.ok(text.includes('"he said ""hi"""'), '引号未转义')
  assert.ok(text.trimEnd().split('\n').length === 3, '应为表头 + 2 行')
})

test('JSON：按列顺序输出对象数组', async () => {
  const { ctx, dir } = await setup()
  const [result] = await call(ctx, {
    rows: [{ a: 1, b: 2 }],
    path: 'out.json',
    format: 'json',
  })
  assert.equal(result?.isError, undefined, result?.content)

  const parsed = JSON.parse(await readFile(join(dir, 'out.json'), 'utf8'))
  assert.deepEqual(parsed, [{ a: 1, b: 2 }])
})

test('空行数组不写文件', async () => {
  const { ctx } = await setup()
  const [result] = await call(ctx, { rows: [], path: 'empty.csv' })
  assert.equal(result?.content, '(没有可导出的行)')
})

test('自动创建缺失的目录', async () => {
  const { ctx, dir } = await setup()
  const [result] = await call(ctx, { rows: [{ a: 1 }], path: 'nested/dir/data.csv' })
  assert.equal(result?.isError, undefined, result?.content)
  const text = await readFile(join(dir, 'nested/dir/data.csv'), 'utf8')
  assert.ok(text.includes('a'))
})
