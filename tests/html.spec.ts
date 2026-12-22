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

test('常见的字段规则写法都能解析', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  const page = '<div class="post"><h2 class="entry-title"><a href="/a">标题</a></h2></div>'
  const target = { itemSelector: '.post' }

  const cases: Record<string, string>[] = [
    { title: '.entry-title a' },
    { link: '.entry-title a@href' },
    { cls: '@class' },
    { tag: '@tagName' },
  ]
  for (const fields of cases) {
    const result = await ctx.html.query({ html: page, ...target, fields })
    const key = Object.keys(fields)[0]!
    const expected: Record<string, string> = {
      title: '标题',
      link: '/a',
      cls: 'post',
      tag: 'div',
    }
    assert.equal(result.rows[0]?.[key], expected[key], JSON.stringify(fields))
  }

  // `attr:href` 是 `@href` 的别名，取条目自身属性；条目 div 没有 href，返回空串而不是报错
  const alias = await ctx.html.query({ html: page, ...target, fields: { link: 'attr:href' } })
  assert.equal(alias.rows[0]?.['link'], '')

  // `a@text` 与 `a` 同义：都是取该节点的文本，不会被当成属性名而拿到空串
  const text = await ctx.html.query({ html: page, ...target, fields: { title: '.entry-title a@text' } })
  assert.equal(text.rows[0]?.['title'], '标题')
})

test('无法解析的选择器报可操作的错误，而不是底层伪类异常', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  await assert.rejects(
    () =>
      ctx.html.query({
        html: '<div class="post"></div>',
        itemSelector: '.post',
        fields: { bad: 'div|span' },
      }),
    /字段「bad」的选择器无法解析[\s\S]*支持的规则写法/,
  )
})

test('item_selector 语法错误时报可操作的错误，并指向骨架', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  await assert.rejects(
    () =>
      ctx.html.query({
        html: '<div class="post"></div>',
        itemSelector: 'div[',
        fields: {},
      }),
    /item_selector 无法解析：div\[[\s\S]*format=outline/,
  )
})

test('结构骨架折叠重复条目并忽略无名容器', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  const items = Array.from(
    { length: 12 },
    (_, i) => `<div id="post-${100 + i}" class="post clearfix"><h3 class="entry-title"><a href="/a${i}">标题${i}</a></h3></div>`,
  ).join('')
  const page = `<html><body><div><section class="list">${items}</section></div></body></html>`

  const { text } = await ctx.html.outline(page)
  const lines = text.split('\n')

  // 无名 div / section 不占层级，缩进从 section 这一层开始
  assert.ok(lines.some((line) => line.trim().startsWith('section.list')), text)
  // 12 个同类条目折叠成一行，并标出总数
  assert.equal(lines.filter((line) => line.includes('div.post')).length, 1, text)
  assert.match(text, /div\.post\.clearfix[\s\S]*× 12/)
  // 递增 id 不显示成选择器
  assert.ok(!text.includes('#post-100'), text)
  // 条目内部字段照常展开，模型据此取字段
  assert.ok(text.includes('h3.entry-title'))
})

test('结构骨架画出名条目容器，模型不会把选择器写成跨层的严格父子', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  const items = Array.from(
    { length: 5 },
    (_, i) => `<li><a class="fl pc_1600" title="t${i}">标题${i}</a><span>2026-12-0${i + 1}</span></li>`,
  ).join('')
  const page = `<html><body><div class="list-content"><ul>${items}</ul></div></body></html>`

  const { text } = await ctx.html.outline(page)
  // `ul` 是唯一一层，穿透后仍能看出条目在 li 里
  assert.match(text, /div\.list-content[\s\S]*ul > li  × 5[\s\S]*a\.fl\.pc_1600/, text)
  // 无 class 的日期叶子要画出来，否则模型不知道该用哪个选择器取日期
  assert.match(text, /span  "2026-12-01"/, text)
})

test('结构骨架不把注释里的片段当文本', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  const page = '<body><div class="box"><!-- <li> <a href="/x">旧版</a> --></div></body>'
  const { text } = await ctx.html.outline(page)
  assert.ok(!text.includes('<li>'), text)
  assert.ok(!text.includes('旧版'), text)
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

test('相邻单元格之间留出分隔，数字不会粘成一串', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)

  // 压缩过的页面里标签之间没有空白，直接取 text() 会得到「2024123456.7%」
  const page = await ctx.html.text('<table><tr><td>2024</td><td>12345</td><td>6.7%</td></tr></table>')
  assert.equal(page.text, '2024 12345 6.7%')
})

test('正文抽取剥离导航、页眉、页脚与侧栏', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  const page = `<!doctype html><html><body>
<header><nav><a href="/">首页</a><a href="/news">新闻</a></nav></header>
<main><article><h1>标题</h1><p>正文内容在这里</p></article></main>
<aside><div class="ad">广告推荐</div></aside>
<footer>版权所有 ICP 备案</footer>
</body></html>`

  const result = await ctx.html.text(page)
  assert.match(result.text, /正文内容在这里/)
  assert.match(result.text, /标题/)
  assert.ok(!result.text.includes('首页'), result.text)
  assert.ok(!result.text.includes('广告推荐'), result.text)
  assert.ok(!result.text.includes('版权所有'), result.text)
})

test('整页内容都在导航里时退回未剥离的正文，不返回空', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  const page = '<html><body><nav><a href="/a">唯一内容</a></nav></body></html>'

  const result = await ctx.html.text(page)
  assert.match(result.text, /唯一内容/)
})

test('抽取 JSON-LD 结构化数据，@graph 展开并跳过坏 JSON', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  const page = `<!doctype html><html><head>
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"NewsArticle","headline":"新闻标题","datePublished":"2026-12-01"},{"@type":"Person","name":"作者"}]}</script>
<script type="application/ld+json">{坏掉的 JSON</script>
</head><body><p>正文</p><script type="application/ld+json">{"@type":"Organization","name":"示例"}</script></body></html>`

  const result = await ctx.html.text(page)
  assert.ok(result.structured !== undefined)
  const parsed = JSON.parse(result.structured)
  assert.equal(parsed.length, 3)
  assert.equal(parsed[0].headline, '新闻标题')
  assert.equal(parsed[1].name, '作者')
  assert.equal(parsed[2].name, '示例')
})

test('没有 JSON-LD 时不输出 structured 字段', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  const result = await ctx.html.text('<html><body><p>纯正文</p></body></html>')
  assert.equal(result.structured, undefined)
})

test('JSON-LD 过大时截断并标注', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  const big = JSON.stringify({ '@type': 'Thing', description: '字'.repeat(3000) })
  const page = `<html><head><script type="application/ld+json">${big}</script></head><body><p>正文</p></body></html>`

  const result = await ctx.html.text(page)
  assert.ok(result.structured !== undefined)
  assert.ok(result.structured.length <= 2000 + 20, String(result.structured.length))
  assert.match(result.structured, /已截断/)
})

test('正文区图片地址：懒加载属性优先，跳过 data: 并去重', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  const page = `<!doctype html><html><body><article>
<p>正文</p>
<img data-src="/a.jpg" src="/placeholder.gif">
<img src="https://cdn.test/b.png">
<img src="/a.jpg">
<img src="data:image/png;base64,AAAA">
</article></body></html>`

  const result = await ctx.html.text(page)
  assert.deepEqual(result.images, [{ src: '/a.jpg' }, { src: 'https://cdn.test/b.png' }])
})

test('图片带图注：优先 figcaption，其次 alt', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  const page = `<!doctype html><html><body><article>
<p>正文</p>
<figure><img src="/chart.png" alt="备用说明"><figcaption>Accuracy with L2 regularization or weight decay</figcaption></figure>
<img src="/icon.png" alt="站点图标">
<img src="/plain.png">
</article></body></html>`

  const result = await ctx.html.text(page)
  assert.deepEqual(result.images, [
    { src: '/chart.png', caption: 'Accuracy with L2 regularization or weight decay' },
    { src: '/icon.png', caption: '站点图标' },
    { src: '/plain.png' },
  ])
})

test('没有图片时不输出 images 字段', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  const result = await ctx.html.text('<html><body><p>纯文字</p></body></html>')
  assert.equal(result.images, undefined)
})

test('图片清单只取清洗后的正文区，不含页眉页脚配图', async () => {
  const ctx = new Context()
  await ctx.plugin(CheerioParser)
  const page = `<!doctype html><html><body>
<header><img src="/logo.png"></header>
<article><p>很长的正文内容，用来确保正文区能被识别出来。</p><img src="/content.jpg"></article>
<footer><img src="/footer.png"></footer>
</body></html>`

  const result = await ctx.html.text(page)
  assert.deepEqual(result.images, [{ src: '/content.jpg' }])
})
