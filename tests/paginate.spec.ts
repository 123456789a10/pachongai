import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import Tools from '@coridis/tools'
import Web from '@coridis/web'
import Html from '@coridis/html-cheerio'
import Robots from '@coridis/robots'
import { registerLocalFetch } from './support/local-fetch.ts'
import * as Paginate from '@coridis/tool-paginate'

const ROWS_PER_PAGE = 2
const TOTAL_PAGES = 3

async function startServer({ disallow = false } = {}) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/robots.txt') {
      res.setHeader('content-type', 'text/plain; charset=utf-8')
      res.end(disallow ? 'User-agent: *\nDisallow: /list\n' : 'User-agent: *\nAllow: /\n')
      return
    }
    if (url.pathname === '/list') {
      const page = Number(url.searchParams.get('page') ?? '1')
      const items = Array.from({ length: ROWS_PER_PAGE }, (_, i) => {
        const n = (page - 1) * ROWS_PER_PAGE + i + 1
        return `<li><a href="/detail/${n}">标题${n}</a><span class="t">${n * 10}</span></li>`
      }).join('')
      res.setHeader('content-type', 'text/html; charset=utf-8')
      res.end(`<html><body><ul class="list">${items}</ul></body></html>`)
      return
    }
    res.statusCode = 404
    res.end('not found')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return { server, base: `http://127.0.0.1:${port}` }
}

async function setup(config = {}) {
  const ctx = new Context()
  await ctx.plugin(Tools)
  await ctx.plugin(Web, {})
  registerLocalFetch(ctx)
  await ctx.plugin(Html, {})
  await ctx.plugin(Robots, { userAgent: 'coridis-bot/0.1' })
  Paginate.apply(ctx, config)
  return ctx
}

function crawl(ctx, args) {
  return ctx.tools.execute([{ id: 'c1', name: 'crawl_pages', arguments: args }])
}

const FIELDS = { 标题: 'a', 链接: 'a@href', 数值: '.t' }

test('按页码翻完三页并附来源字段', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      fields: FIELDS,
      max_pages: TOTAL_PAGES,
      format: 'json',
    })
    assert.equal(result.isError, undefined, result.content)

    const rows = JSON.parse(result.content)
    assert.equal(rows.length, ROWS_PER_PAGE * TOTAL_PAGES)
    assert.ok(rows[0]._source_url.includes('page=1'), '缺少来源 URL')
    assert.ok(rows[0]._fetched_at, '缺少抓取时间')
    assert.equal(rows[0]._robots, 'allowed', '缺少 robots 判定记录')
    assert.equal(rows[0].标题, '标题1')
    assert.equal(rows[1].数值, '20')
  } finally {
    server.close()
  }
})

test('选择器没命中时回执带上结构骨架，省掉模型盲试的几轮', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.no-such-item',
      fields: FIELDS,
    })
    assert.match(result.content, /没有命中条目/)
    assert.match(result.content, /ul\.list/, result.content)
    assert.match(result.content, /li/, result.content)
  } finally {
    server.close()
  }
})

test('字段规则全空时也附结构骨架，并说明条目已命中', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      fields: { 标题: '.missing', 日期: '.also-missing' },
    })
    assert.match(result.content, /字段全部为空/)
    assert.match(result.content, /ul\.list/, result.content)
  } finally {
    server.close()
  }
})

test('默认 tsv 输出带表头与汇总', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      fields: FIELDS,
      max_pages: 2,
    })
    assert.match(result.content, /共访问 2 页，得到 4 行/)
    const lines = result.content.split('\n')
    const header = lines.find((line) => line.includes('_source_url'))
    assert.ok(header, '缺少表头')
    assert.ok(header.includes('_fetched_at'), '表头缺少抓取时间列')
    assert.ok(header.includes('_robots'), '表头缺少 robots 判定列')
  } finally {
    server.close()
  }
})

test('robots 禁止时一页都不抓', async () => {
  const { server, base } = await startServer({ disallow: true })
  try {
    const ctx = await setup()
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      fields: FIELDS,
      max_pages: 3,
    })
    assert.match(result.content, /robots 拒绝/)
    assert.match(result.content, /命中规则 \/list/)
    assert.match(result.content, /不会绕过/)
    assert.match(result.content, /没有抓到数据/)
  } finally {
    server.close()
  }
})

test('url 缺少 {page} 且要翻多页时给出明确提示', async () => {
  const ctx = await setup()
  const [result] = await crawl(ctx, {
    url: 'https://example.test/list',
    item_selector: 'li',
    max_pages: 3,
  })
  assert.match(result.content, /必须包含 \{page\}/)
})

test('只要一页时直接抓该页，不要求 {page} 占位符', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const [result] = await crawl(ctx, {
      url: `${base}/list?page=2`,
      item_selector: '.list li',
      fields: FIELDS,
      max_pages: 1,
      format: 'json',
    })
    assert.equal(result.isError, undefined, result.content)
    const rows = JSON.parse(result.content)
    assert.equal(rows.length, ROWS_PER_PAGE)
    assert.equal(rows[0].标题, '标题3')
  } finally {
    server.close()
  }
})

test('没有渲染后端时自动退回默认后端，不因缺 chrome 失败', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      fields: FIELDS,
      max_pages: 1,
      format: 'json',
    })
    assert.equal(result.isError, undefined, result.content)
    assert.equal(JSON.parse(result.content).length, ROWS_PER_PAGE)
  } finally {
    server.close()
  }
})

test('有 chrome 时优先用它取 HTML，不消耗 Firecrawl 配额', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const calls: string[] = []
    const html = `<html><body><ul class="list"><li><a href="/d/1">标题1</a></li></ul></body></html>`
    for (const id of ['firecrawl', 'chrome']) {
      ctx.web.registerFetchProvider({
        id,
        available: () => true,
        async fetch(request) {
          calls.push(id)
          return { url: request.url, status: 200, contentType: 'text/html', text: html }
        },
      })
    }
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      fields: { 标题: 'a' },
      max_pages: 1,
    })
    assert.equal(result.isError, undefined, result.content)
    assert.deepEqual(calls, ['chrome'], 'Chrome 可用时不该消耗 Firecrawl 配额')
  } finally {
    server.close()
  }
})

test('chrome 抓取失败时退到 firecrawl，单页失败不中断翻页', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const html = `<html><body><ul class="list"><li><a href="/d/1">标题1</a></li></ul></body></html>`
    ctx.web.registerFetchProvider({
      id: 'chrome',
      available: () => true,
      async fetch() {
        throw new Error('Chrome 启动失败')
      },
    })
    ctx.web.registerFetchProvider({
      id: 'firecrawl',
      available: () => true,
      async fetch(request) {
        return { url: request.url, status: 200, contentType: 'text/html', text: html }
      },
    })
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      fields: { 标题: 'a' },
      max_pages: 1,
    })
    assert.equal(result.isError, undefined, result.content)
    assert.match(result.content, /标题1/)
  } finally {
    server.close()
  }
})

test('显式指定的后端不可用时报错，不静默改用其他后端', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      provider: 'chrome',
      max_pages: 1,
    })
    assert.equal(result.isError, true)
    assert.match(result.content, /chrome/)
  } finally {
    server.close()
  }
})

test('页码步长为 2 时跳过奇数页', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      fields: FIELDS,
      page: { start: 1, step: 2 },
      max_pages: 2,
      format: 'json',
    })
    const rows = JSON.parse(result.content)
    assert.equal(rows[0]._source_url.includes('page=1'), true)
    assert.equal(rows[2]._source_url.includes('page=3'), true)
  } finally {
    server.close()
  }
})

test('单页超时后停下并保留已抓到的行', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup({ timeBudgetMs: 1_000 })
    let call = 0
    ctx.web.registerFetchProvider({
      id: 'firecrawl',
      available: () => true,
      async fetch(request, signal) {
        call += 1
        if (call === 1) {
          return {
            url: request.url,
            status: 200,
            contentType: 'text/html',
            text: `<html><body><ul class="list"><li><a href="/d/1">标题1</a></li></ul></body></html>`,
          }
        }
        await new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('已取消')))
        })
        throw new Error('unreachable')
      },
    })
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      fields: { 标题: 'a' },
      max_pages: 3,
    })
    assert.equal(result.isError, undefined, result.content)
    assert.match(result.content, /标题1/)
    // 单页超时用的就是剩余预算，两种停止原因说的是同一件事
    assert.match(result.content, /抓取失败|时间预算/, result.content)
  } finally {
    server.close()
  }
})

test('表格回执超过字符上限时按整行裁剪，并在汇总里说明', async () => {
  const { server, base } = await startServer()
  try {
    // 三页六行，每行约 90 字符；预算只够放前两行
    const ctx = await setup({ maxOutputChars: 300 })
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      fields: FIELDS,
      max_pages: TOTAL_PAGES,
    })
    assert.match(result.content, /回执超过 300 字符，只返回前 \d+ 行/)
    assert.doesNotMatch(result.content, /…/, '整行裁剪不应把某一行切一半')
    const table = result.content.split('\n\n')[1]!.split('\n')
    assert.ok(table.length < ROWS_PER_PAGE * TOTAL_PAGES + 1, result.content)
  } finally {
    server.close()
  }
})

test('单元格过长时截断，不让一列吃掉整份回执', async () => {
  const long = 'x'.repeat(2_000)
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/robots.txt') {
      res.end('User-agent: *\nAllow: /\n')
      return
    }
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end(`<html><body><ul class="list"><li><a href="/d">${long}</a></li></ul></body></html>`)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const ctx = await setup()
    const [result] = await crawl(ctx, {
      url: `http://127.0.0.1:${port}/list?page={page}`,
      item_selector: '.list li',
      fields: { 标题: 'a' },
      max_pages: 1,
    })
    const row = result.content.split('\n\n')[1]!.split('\n')[1]!
    const cell = row.split('\t')[0]!
    assert.ok(cell.length < 500, `单元格没有截断：${cell.length} 字符`)
    assert.ok(cell.endsWith('…'), cell.slice(-20))
  } finally {
    server.close()
  }
})

test('json 回执也受字符上限约束，超出时整行舍弃并说明', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup({ maxOutputChars: 400 })
    const [result] = await crawl(ctx, {
      url: `${base}/list?page=1`,
      item_selector: '.list li',
      fields: { 标题: 'a' },
      max_pages: 1,
      format: 'json',
    })
    assert.ok(result.content.length <= 400, `回执 ${result.content.length} 字符超预算`)
    // 仍是合法 JSON：超预算时整行舍弃，而不是切在半个对象上
    assert.equal(JSON.parse(result.content).length, 2)
  } finally {
    server.close()
  }
})

test('重定向到白名单外的主机时停止，不把落点内容当成来源', async () => {
  // 起始页属于白名单，但它 302 到另一台主机：只校验请求地址会让越界内容混进结果
  const { server, base } = await startServer()
  const other = createServer((req, res) => {
    if (req.url === '/robots.txt') {
      res.setHeader('content-type', 'text/plain')
      res.end('User-agent: *\nAllow: /\n')
      return
    }
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end('<html><body><ul class="list"><li><span class="t">999</span></li></ul></body></html>')
  })
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve))
  const otherBase = `http://127.0.0.1:${other.address().port}`
  const redirector = createServer((req, res) => {
    if (req.url === '/robots.txt') {
      res.setHeader('content-type', 'text/plain')
      res.end('User-agent: *\nAllow: /\n')
      return
    }
    res.statusCode = 302
    res.setHeader('location', `${otherBase}${req.url}`)
    res.end()
  })
  // 起始页挂在 localhost 上，302 却指向 127.0.0.1：同一个端口，不同的主机名，
  // 白名单按主机名判定，正好覆盖「请求地址合规、落点越界」这一种
  await new Promise((resolve) => redirector.listen(0, resolve))
  const redirectBase = `http://localhost:${redirector.address().port}`
  try {
    const ctx = await setup()
    const [result] = await crawl(ctx, {
      url: `${redirectBase}/list`,
      item_selector: '.list li',
      fields: FIELDS,
      max_pages: 1,
      plan: { allowedHosts: [new URL(redirectBase).hostname] },
    })
    assert.match(result.content, /没有抓到数据/)
    assert.match(result.content, /重定向到 127\.0\.0\.1，不在计划白名单内/)
    assert.doesNotMatch(result.content, /999/)
  } finally {
    server.close()
    redirector.close()
    other.close()
  }
})
