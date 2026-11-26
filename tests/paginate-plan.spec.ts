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

async function startServer() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/robots.txt') {
      res.end('User-agent: *\nAllow: /\n')
      return
    }
    if (url.pathname === '/list') {
      const page = Number(url.searchParams.get('page') ?? '1')
      const items = Array.from({ length: ROWS_PER_PAGE }, (_, i) => {
        const n = (page - 1) * ROWS_PER_PAGE + i + 1
        return `<li><a href="/d/${n}">标题${n}</a></li>`
      }).join('')
      res.setHeader('content-type', 'text/html; charset=utf-8')
      res.end(`<html><body><ul class="list">${items}</ul></body></html>`)
      return
    }
    res.statusCode = 404
    res.end('nf')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return { server, base: `http://127.0.0.1:${port}` }
}

async function setup() {
  const ctx = new Context()
  await ctx.plugin(Tools)
  await ctx.plugin(Web, {})
  registerLocalFetch(ctx)
  await ctx.plugin(Html, {})
  await ctx.plugin(Robots, { userAgent: 'coridis-bot/0.1' })
  Paginate.apply(ctx, {})
  return ctx
}

function crawl(ctx, args) {
  return ctx.tools.execute([{ id: 'c1', name: 'crawl_pages', arguments: args }])
}

test('计划白名单不含目标域名时，一页都不抓', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      fields: { 标题: 'a' },
      max_pages: 3,
      plan: { allowedHosts: ['example.com'] },
    })
    assert.match(result.content, /不在计划白名单内/)
    assert.match(result.content, /没有抓到数据/)
  } finally {
    server.close()
  }
})

test('计划的 maxRows 会截断结果', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      fields: { 标题: 'a' },
      max_pages: 3,
      format: 'json',
      plan: { allowedHosts: ['127.0.0.1'], limits: { maxRows: 3 } },
    })
    const rows = JSON.parse(result.content)
    assert.equal(rows.length, 3, `实际 ${rows.length} 行`)
  } finally {
    server.close()
  }
})

test('计划的 maxPages 会覆盖调用参数', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      fields: { 标题: 'a' },
      max_pages: 3,
      format: 'json',
      plan: { allowedHosts: ['127.0.0.1'], limits: { maxPages: 1 } },
    })
    const rows = JSON.parse(result.content)
    assert.equal(rows.length, ROWS_PER_PAGE, `实际 ${rows.length} 行`)
    assert.ok(rows.every((row) => row._source_url.includes('page=1')))
  } finally {
    server.close()
  }
})

test('超过计划的时间预算会停止', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const started = Date.now()
    const [result] = await crawl(ctx, {
      url: `${base}/list?page={page}`,
      item_selector: '.list li',
      fields: { 标题: 'a' },
      max_pages: 5,
      delay_ms: 300,
      plan: { allowedHosts: ['127.0.0.1'], limits: { timeBudgetMs: 100 } },
    })
    assert.match(result.content, /时间预算/)
    assert.ok(Date.now() - started < 5_000, '没有及时停止')
  } finally {
    server.close()
  }
})
