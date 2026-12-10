import { test } from 'node:test'
import assert from 'node:assert/strict'
import { plainInline, renderMarkdown } from '../apps/cli/src/markdown.ts'

test('标题与强调去掉标记', () => {
  const out = renderMarkdown('## 湛江天气\n\n**要点**', 40).join('\n')
  assert.doesNotMatch(out, /#|\*\*/)
  assert.match(out, /湛江天气/)
  assert.match(out, /要点/)
})

test('无序列表改成圆点', () => {
  assert.match(renderMarkdown('- 明天降温', 40).join('\n'), /• 明天降温/)
})

test('行内代码与链接不留原始标记', () => {
  const out = renderMarkdown('运行 `dsh prompt`，详见 [文档](https://example.com)', 60).join('\n')
  assert.doesNotMatch(out, /`/)
  assert.match(out, /dsh prompt/)
  assert.match(out, /文档/)
  assert.match(out, /example\.com/)
})

test('长表格转为卡片，不显示竖线', () => {
  const md = [
    '| 日期 | 天气 | 气温 | 风力 |',
    '| --- | --- | --- | --- |',
    '| 11/24 周二 | 白天是阴天，夜间仍是阴天 | 17°C ~ 24°C | 白天为东北风 3-4 级 |',
  ].join('\n')
  const out = renderMarkdown(md, 40).join('\n')
  assert.doesNotMatch(out, /\|/)
  assert.match(out, /11\/24 周二/)
  assert.match(out, /天气：/)
  assert.match(out, /风力：/)
})

test('短表格按列对齐', () => {
  const md = '| 日期 | 天气 |\n| --- | --- |\n| 11/24 | 阴 |'
  const out = renderMarkdown(md, 40)
  assert.ok(out.every((line) => !line.includes('|')))
  assert.match(out.join('\n'), /日期/)
  assert.match(out.join('\n'), /11\/24/)
})

test('代码块去掉围栏并保留内容', () => {
  const out = renderMarkdown('```ts\nconst a = 1\n```', 40).join('\n')
  assert.doesNotMatch(out, /```/)
  assert.match(out, /const a = 1/)
})

test('plainInline 去掉内联标记', () => {
  assert.equal(plainInline('**粗体**与`代码`'), '粗体与代码')
})

test('图片语法退成「[图] 说明 + 地址」，不显示原始标记', () => {
  const out = renderMarkdown('看图 ![柱状图](https://example.com/a.png)', 60).join('\n')
  assert.doesNotMatch(out, /!\[/)
  assert.match(out, /\[图\]/)
  assert.match(out, /柱状图/)
  assert.match(out, /example\.com\/a\.png/)
})

test('没有说明文字的图片只保留地址', () => {
  const out = renderMarkdown('![](https://example.com/b.png)', 60).join('\n')
  assert.match(out, /\[图\]/)
  assert.match(out, /example\.com\/b\.png/)
  assert.doesNotMatch(out, /!\[/)
})
