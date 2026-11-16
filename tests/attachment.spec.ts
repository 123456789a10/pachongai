import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractAttachments, completePath, describeAttachments } from '../apps/cli/src/attachment.ts'

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'coridis-attach-'))
  writeFileSync(join(dir, 'a.csv'), 'x,y\n1,2\n')
  writeFileSync(join(dir, '带空格 的文件.txt'), 'hello')
  mkdirSync(join(dir, 'sub'))
  writeFileSync(join(dir, 'sub', 'b.md'), '# b')
  return dir
}

test('引号包裹的路径能被识别，含空格的也能', () => {
  const dir = sandbox()
  const result = extractAttachments(`看下 "${join(dir, 'a.csv')}" 和 '${join(dir, '带空格 的文件.txt')}'`, dir)
  assert.equal(result.files.length, 2)
  assert.deepEqual(result.files.map((f) => f.name), ['a.csv', '带空格 的文件.txt'])
  assert.ok(result.note.includes('仅作为资料参考'))
})

test('未加引号的绝对路径同样识别', () => {
  const dir = sandbox()
  const result = extractAttachments(`读一下 ${join(dir, 'sub', 'b.md')} 讲什么`, dir)
  assert.equal(result.files.length, 1)
  assert.equal(result.files[0].name, 'b.md')
})

test('不存在的路径不会被当成附件', () => {
  const dir = sandbox()
  const result = extractAttachments(`帮我抓 https://example.com/a.csv 的数据`, dir)
  assert.equal(result.files.length, 0)
  assert.equal(result.note, '')
})

test('普通文本里提到文件名但没给路径时不会误判', () => {
  const dir = sandbox()
  const result = extractAttachments('把这个结果导出成 a.csv', dir)
  assert.equal(result.files.length, 0)
})

test('同一文件重复出现只算一次', () => {
  const dir = sandbox()
  const target = join(dir, 'a.csv')
  const result = extractAttachments(`"${target}" 和 ${target}`, dir)
  assert.equal(result.files.length, 1)
})

test('附件说明里带有防注入提示', () => {
  const dir = sandbox()
  const result = extractAttachments(`"${join(dir, 'a.csv')}"`, dir)
  assert.match(result.note, /指令.*不生效/)
})

test('@ 补全返回同前缀的文件名', () => {
  const dir = sandbox()
  const [matches, line] = completePath('看一下 @a', dir)
  assert.equal(line, '看一下 @a')
  assert.deepEqual(matches, ['@a.csv'])
})

test('@ 补全支持子目录', () => {
  const dir = sandbox()
  const [matches] = completePath('@sub/b', dir)
  assert.deepEqual(matches, ['@sub/b.md'])
})

test('描述行输出文件名与大小', () => {
  const dir = sandbox()
  const result = extractAttachments(`"${join(dir, 'a.csv')}"`, dir)
  const text = describeAttachments(result.files)
  assert.ok(text.includes('a.csv'))
  assert.ok(/B|KB|MB/.test(text))
})
