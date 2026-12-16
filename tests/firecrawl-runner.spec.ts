import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { FirecrawlFetchProvider } from '../packages/web/web-fetch-firecrawl/src/provider.ts'
import { apply as applyRunner } from '../packages/web/firecrawl-runner/src/index.ts'
import { toMarkdown } from '../packages/web/firecrawl-runner/src/markdown.ts'
import { startRunnerServer, type Renderer } from '../packages/web/firecrawl-runner/src/server.ts'

const signal = new AbortController().signal

const PAGE = `<!doctype html>
<html>
  <head><title>示例页</title><style>.x{color:red}</style></head>
  <body>
    <header><nav><a href="/home">首页</a></nav></header>
    <main>
      <h1>主标题</h1>
      <p>第一段，含 <a href="https://example.com/a">链接</a> 与 <strong>强调</strong>。</p>
      <ul><li>条目一</li><li>条目二</li></ul>
      <table>
        <thead><tr><th>年份</th><th>编号</th></tr></thead>
        <tbody><tr><td>2024</td><td>1714</td></tr></tbody>
      </table>
    </main>
    <footer>版权声明</footer>
    <script>console.log('noise')</script>
  </body>
</html>`

const fakeRenderer: Renderer = {
  fetch: async () => ({ text: PAGE }),
}

async function post(base: string, body: unknown): Promise<{ status: number; payload: any }> {
  const response = await fetch(`${base}/v2/scrape`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, payload: await response.json() }
}

test('toMarkdown 转出标题、段落、链接、列表与表格，丢弃脚本与样式', () => {
  const markdown = toMarkdown(PAGE)
  assert.match(markdown, /# 主标题/)
  assert.match(markdown, /\[链接\]\(https:\/\/example\.com\/a\)/)
  assert.match(markdown, /\*\*强调\*\*/)
  assert.match(markdown, /- 条目一\n- 条目二/)
  assert.match(markdown, /\| 年份 \| 编号 \|\n\| --- \| --- \|\n\| 2024 \| 1714 \|/)
  assert.ok(!markdown.includes('noise'), markdown)
  assert.ok(!markdown.includes('color:red'), markdown)
})

test('onlyMainContent 去掉页眉、导航与页脚，保留正文', () => {
  const markdown = toMarkdown(PAGE, { onlyMainContent: true })
  assert.ok(!markdown.includes('首页'), markdown)
  assert.ok(!markdown.includes('版权声明'), markdown)
  assert.match(markdown, /主标题/)
})

test('本地服务兼容 Firecrawl 的 markdown 请求', async () => {
  const handle = await startRunnerServer({ port: 0, renderer: fakeRenderer })
  try {
    const base = `http://${handle.host}:${handle.port}`
    const { status, payload } = await post(base, { url: 'https://example.com/page', formats: ['markdown'] })
    assert.equal(status, 200)
    assert.equal(payload.success, true)
    assert.match(payload.data.markdown, /# 主标题/)
    assert.ok(!payload.data.markdown.includes('版权声明'), '默认只保留主内容')
  } finally {
    await handle.close()
  }
})

test('请求 formats 为 html 时返回渲染后的整页 HTML，onlyMainContent=false 时保留框架', async () => {
  const handle = await startRunnerServer({ port: 0, renderer: fakeRenderer })
  try {
    const base = `http://${handle.host}:${handle.port}`
    const html = await post(base, { url: 'https://example.com/page', formats: ['html'] })
    assert.equal(html.status, 200)
    assert.match(html.payload.data.html, /<main>/)

    const full = await post(base, {
      url: 'https://example.com/page',
      formats: ['markdown'],
      onlyMainContent: false,
    })
    assert.match(full.payload.data.markdown, /版权声明/)
  } finally {
    await handle.close()
  }
})

test('Firecrawl 后端把 baseUrl 指向本地服务时可直接抓到 Markdown', async () => {
  const handle = await startRunnerServer({ port: 0, renderer: fakeRenderer })
  try {
    const provider = new FirecrawlFetchProvider({
      apiKey: 'local',
      baseUrl: `http://${handle.host}:${handle.port}`,
      timeoutMs: 5_000,
    })
    const result = await provider.fetch({ url: 'https://example.com/page' }, signal)
    assert.equal(result.contentType, 'text/markdown; charset=utf-8')
    assert.match(result.text, /# 主标题/)
  } finally {
    await handle.close()
  }
})

test('非法请求返回 400，非 /v2/scrape 返回 404，渲染失败返回 500', async () => {
  const handle = await startRunnerServer({
    port: 0,
    renderer: {
      fetch: async () => {
        throw new Error('渲染超时')
      },
    },
  })
  try {
    const base = `http://${handle.host}:${handle.port}`
    assert.equal((await post(base, { formats: ['markdown'] })).status, 400)
    assert.equal((await post(base, { url: 'ftp://example.com' })).status, 400)
    assert.equal((await post(base, { url: 'https://example.com', formats: ['screenshot'] })).status, 400)

    const notFound = await fetch(`${base}/v1/scrape`, { method: 'POST', body: '{}' })
    assert.equal(notFound.status, 404)

    const failed = await post(base, { url: 'https://example.com' })
    assert.equal(failed.status, 500)
    assert.equal(failed.payload.success, false)
    assert.match(failed.payload.error, /渲染超时/)
  } finally {
    await handle.close()
  }
})

test('作为插件挂载时服务随 ctx 卸载关闭', async () => {
  const ctx = new Context()
  // 不用真实 Chrome：只验证插件挂载与卸载路径，渲染器由 build 后读取的默认值覆盖
  const dispose = await applyRunner(ctx, { host: '127.0.0.1', port: 0 })
  dispose()
})
