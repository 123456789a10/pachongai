import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ReplyStream, settledText } from '../apps/cli/src/stream.ts'

test('只渲染已经收尾的行，末尾半行与未完成的表格先留着', () => {
  assert.equal(settledText('第一行\n第二'), '第一行')
  assert.equal(settledText('第一行\n'), '第一行')
  assert.equal(settledText('引言\n| a | b |\n| -'), '引言')
  assert.equal(settledText('| a | b |\n|---|---|\n| 1 | 2 |\n'), '| a | b |\n|---|---|\n| 1 | 2 |')
})

test('增量逐段追加时只打印新增的行', () => {
  const out: string[] = []
  const log = console.log
  console.log = (line: string) => void out.push(line)
  try {
    const stream = new ReplyStream(() => 'model · 1s')
    for (const chunk of '第一行\n第二行\n第三') stream.push(chunk)
    // 第一行与第二行已收尾，第三行还在增长
    assert.equal(out.length, 1 + 2, out.join('\n'))
    stream.close()
    // 收尾时补画剩下的内容与底边
    assert.ok(out.at(-1)!.includes('╰'), out.join('\n'))
  } finally {
    console.log = log
  }
})

test('没有正文时不画卡，交给调用方回退', () => {
  const out: string[] = []
  const log = console.log
  console.log = (line: string) => void out.push(line)
  try {
    const stream = new ReplyStream(() => '')
    assert.equal(stream.close(), false)
    assert.deepEqual(out, [])
    stream.push('只有半行')
    assert.equal(stream.close(), true)
    assert.ok(out[0]!.includes('回复'), out.join('\n'))
  } finally {
    console.log = log
  }
})

test('工具卡插入前收束当前卡，之后另起一张', () => {
  const out: string[] = []
  const log = console.log
  console.log = (line: string) => void out.push(line)
  try {
    const stream = new ReplyStream(() => '')
    stream.push('先查一下\n')
    assert.equal(stream.break(), true)
    assert.equal(stream.break(), false)
    stream.push('查到了\n')
    stream.close()
    const tops = out.filter((line) => line.includes('回复')).length
    const bottoms = out.filter((line) => line.startsWith('\u001b') || line.startsWith('╰')).length
    assert.equal(tops, 2, out.join('\n'))
    assert.equal(bottoms, 2, out.join('\n'))
  } finally {
    console.log = log
  }
})

test('收口后记下画过的正文，供调用方去重', () => {
  const log = console.log
  console.log = () => {}
  try {
    const stream = new ReplyStream(() => '')
    assert.equal(stream.lastPainted, '')
    stream.push('先说一段\n')
    stream.break()
    assert.equal(stream.lastPainted, '先说一段')
    stream.push('再说一段\n')
    stream.close()
    assert.equal(stream.lastPainted, '再说一段')
  } finally {
    console.log = log
  }
})

test('收尾时丢掉正文末尾的换行，卡片里不多出空行', () => {
  const out: string[] = []
  const log = console.log
  console.log = (line: string) => void out.push(line.replace(/\u001b\[[0-9;]*m/gu, ''))
  try {
    const stream = new ReplyStream(() => '')
    stream.push('答复\n\n')
    stream.close()
    const body = out.filter((line) => line.startsWith('│') && line.trim() !== '│')
    assert.equal(body.length, 1, out.join('\n'))
  } finally {
    console.log = log
  }
})
