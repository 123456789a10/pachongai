import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import Tools from '@coridis/tools'
import Web from '@coridis/web'
import Robots from '@coridis/robots'
import { registerLocalFetch } from './support/local-fetch.ts'
import * as Sitemap from '@coridis/tool-sitemap'
import { extractLocs, isIndex, isUrlset } from '../packages/crawl/tool-sitemap/src/index.ts'

async function startServer() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const origin = `http://${req.headers.host}`
    if (url.pathname === '/robots.txt') {
      res.setHeader('content-type', 'text/plain')
      res.end(`User-agent: *\nDisallow: /private\nSitemap: ${origin}/sitemap.xml\n`)
      return
    }
    if (url.pathname === '/sitemap.xml') {
      res.setHeader('content-type', 'application/xml')
      res.end(`<?xml version="1.0"?><sitemapindex><sitemap><loc>${origin}/news.xml</loc></sitemap><sitemap><loc>${origin}/docs.xml</loc></sitemap></sitemapindex>`)
      return
    }
    if (url.pathname === '/news.xml') {
      res.setHeader('content-type', 'application/xml')
      res.end(`<urlset><url><loc>${origin}/news/1</loc></url><url><loc>${origin}/news/2</loc></url><url><loc>${origin}/private/hidden</loc></url></urlset>`)
      return
    }
    if (url.pathname === '/docs.xml') {
      res.setHeader('content-type', 'application/xml')
      res.end(`<urlset><url><loc>${origin}/docs/guide</loc></url></urlset>`)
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
  await ctx.plugin(Robots, { userAgent: 'coridis-bot/0.1' })
  Sitemap.apply(ctx, config)
  return ctx
}

function discover(ctx, args) {
  return ctx.tools.execute([{ id: 'c1', name: 'discover_urls', arguments: args }])
}

test('解析 sitemapindex 与 urlset，并展开子地图', () => {
  const index = '<sitemapindex><sitemap><loc>https://x.test/s1.xml</loc></sitemap></sitemapindex>'
  assert.equal(isIndex(index), true)
  assert.equal(isUrlset(index), false)
  assert.deepEqual(extractLocs(index, 10), ['https://x.test/s1.xml'])

  const urlset = '<urlset><url><loc><![CDATA[https://x.test/a?x=1&y=2]]></loc></url></urlset>'
  assert.equal(isUrlset(urlset), true)
  assert.deepEqual(extractLocs(urlset, 10), ['https://x.test/a?x=1&y=2'])
})

test('从 robots.txt 声明的 sitemap 发现地址，并按 robots 过滤禁止路径', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const [result] = await discover(ctx, { url: `${base}/` })
    assert.equal(result.isError, undefined, result.content)
    const content = String(result.content)
    assert.match(content, /news\/1/)
    assert.match(content, /news\/2/)
    assert.match(content, /docs\/guide/)
    assert.doesNotMatch(content, /private\/hidden/, '被 robots 禁止的地址不该返回')
    assert.match(content, /过滤 1 个禁止地址/)
    assert.match(content, /robots\.txt（http:\/\/127\.0\.0\.1:\d+\/robots\.txt）声明了 1 个站点地图/)
  } finally {
    server.close()
  }
})

test('path_prefix 与 contains 可收窄结果，max_urls 截断', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup()
    const [filtered] = await discover(ctx, { url: `${base}/`, path_prefix: '/news/' })
    assert.match(String(filtered.content), /news\/1/)
    assert.ok(!String(filtered.content).includes('docs/guide'))

    const [capped] = await discover(ctx, { url: `${base}/`, max_urls: 1 })
    const lines = String(capped.content).split('\n').filter((line) => line.includes('\t'))
    assert.equal(lines.length, 1)
    assert.match(String(capped.content), /已截断/)
  } finally {
    server.close()
  }
})

test('robots 整站禁止某站点地图时直接拒绝，不读取', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/robots.txt') {
      res.end('User-agent: *\nDisallow: /\n')
      return
    }
    res.setHeader('content-type', 'application/xml')
    res.end('<urlset><url><loc>http://127.0.0.1/sneaky</loc></url></urlset>')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`
  try {
    const ctx = await setup()
    const [result] = await discover(ctx, { url: `${base}/sitemap.xml` })
    const content = String(result.content)
    assert.match(content, /robots\.txt 不允许抓取该站点地图/)
    assert.ok(!content.includes('/sneaky'))
  } finally {
    server.close()
  }
})

test('include_disallowed 保留被禁止地址用于定位原因', async () => {
  const { server, base } = await startServer()
  try {
    const ctx = await setup({ respectRobots: false })
    const [result] = await discover(ctx, { url: `${base}/`, include_disallowed: true })
    assert.match(String(result.content), /private\/hidden/)
  } finally {
    server.close()
  }
})
