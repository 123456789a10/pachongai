import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import CheerioParser from '@coridis/html-cheerio'

const PAGE = `<!doctype html><html><head><title>示例列表</title>
<style>.x{color:red}</style></head><body>
<script>console.log('不该出现')</script>
<ul class="list">
  <li><a href="/a1">条目一</a><span class="p">12</span></li>
  <li><a href="/a2">条目二</a><span class="p">34</span></li>
  <li><a href="/a3">条目三</a><span class="p">56</span></li>
</ul>
</body></html>`

test('按条目抽取字段', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)

  const result = await ctx.html.query({
    html: PAGE,
    itemSelector: 'ul.list > li',
    fields: { title: 'a', href: 'a@href', price: 'span.p' },
  })

  assert.equal(result.total, 3)
  assert.equal(result.truncated, false)
  assert.deepEqual(result.rows[0], { title: '条目一', href: '/a1', price: '12' })
  assert.equal(result.rows[2]?.title, '条目三')
})

test('limit 截断时标记 truncated', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)

  const result = await ctx.html.query({
    html: PAGE,
    itemSelector: 'li',
    fields: { title: 'a' },
    limit: 2,
  })

  assert.equal(result.total, 3)
  assert.equal(result.rows.length, 2)
  assert.equal(result.truncated, true)
})

test('正文抽取剔除脚本与样式', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)

  const page = await ctx.html.text(PAGE)
  assert.equal(page.title, '示例列表')
  assert.ok(page.text.includes('条目一'))
  assert.ok(!page.text.includes('不该出现'))
  assert.ok(!page.text.includes('color:red'))
})
