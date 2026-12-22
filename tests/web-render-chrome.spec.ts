import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildArgs, buildInteractiveArgs } from '../packages/web/web-render-chrome/src/index.ts'

test('Chrome 参数带导航超时，避免持续请求的页面把 dump-dom 挂住', () => {
  const args = buildArgs({
    url: 'https://news.sina.com.cn/',
    budgetMs: 12_000,
    pageTimeoutMs: 15_000,
    userAgent: 'coridis-bot/0.1',
  })
  assert.ok(args.includes('--timeout=15000'), args.join(' '))
  assert.ok(args.includes('--virtual-time-budget=12000'), args.join(' '))
})

test('额外参数保留在 URL 之前、内置参数之后', () => {
  const args = buildArgs({
    url: 'https://x.test/',
    budgetMs: 1_000,
    pageTimeoutMs: 2_000,
    userAgent: 'ua',
    extraArgs: ['--proxy-server=http://127.0.0.1:1'],
  })
  const proxy = args.indexOf('--proxy-server=http://127.0.0.1:1')
  assert.ok(proxy > 0, args.join(' '))
  assert.ok(proxy < args.indexOf('--dump-dom'), args.join(' '))
  assert.equal(args.at(-1), 'https://x.test/')
})

test('声明中文优先，站点不会按浏览器默认的 en-US 返回 404', () => {
  const args = buildArgs({ url: 'https://x.test/', budgetMs: 1_000, pageTimeoutMs: 2_000, userAgent: 'ua' })
  assert.ok(args.includes('--accept-lang=zh-CN,zh;q=0.9'), args.join(' '))
})

test('acceptLanguage 可配置，显式传入时覆盖默认值', () => {
  const args = buildArgs({
    url: 'https://x.test/',
    budgetMs: 1_000,
    pageTimeoutMs: 2_000,
    userAgent: 'ua',
    acceptLanguage: 'en-US,en;q=0.9',
  })
  assert.ok(args.includes('--accept-lang=en-US,en;q=0.9'), args.join(' '))
})

test('CDP 模式不传 --dump-dom / --virtual-time-budget / --timeout，这三个参数会让新建目标失效', () => {
  const args = buildInteractiveArgs({ userAgent: 'coridis-bot/0.1' })
  assert.ok(!args.includes('--dump-dom'), args.join(' '))
  assert.ok(!args.some((item) => item.startsWith('--virtual-time-budget=')), args.join(' '))
  assert.ok(!args.some((item) => item.startsWith('--timeout=')), args.join(' '))
  assert.ok(args.includes('--remote-debugging-port=0'), args.join(' '))
  assert.ok(args.includes('--user-agent=coridis-bot/0.1'), args.join(' '))
})

test('CDP 交互渲染：点击展开折叠区、滚动触发懒加载后导出 DOM', { timeout: 60_000 }, async (t) => {
  const { spawnSync } = await import('node:child_process')
  const probe = spawnSync('google-chrome', ['--version'], { encoding: 'utf8' })
  if (probe.status !== 0) {
    t.skip('本机没有 google-chrome')
    return
  }
  const { createServer } = await import('node:http')
  const { renderInteractive } = await import('../packages/web/web-render-chrome/src/index.ts')
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end(
      '<html><body>' +
        '<div id="hidden" style="display:none">折叠区公开内容</div>' +
        '<button id="more" onclick="document.getElementById(&quot;hidden&quot;).style.display=&quot;block&quot;; this.remove()">展开</button>' +
        '<div style="height:3000px"></div>' +
        '<div id="lazy"></div>' +
        '<script>window.addEventListener("scroll", () => { document.getElementById("lazy").textContent = "滚动后加载的条目" })</script>' +
        '</body></html>',
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  const url = `http://127.0.0.1:${port}/page`
  try {
    const rendered = await renderInteractive({
      binary: 'google-chrome',
      launchArgs: buildInteractiveArgs({ userAgent: 'coridis-bot/0.1' }),
      url,
      actions: [{ type: 'click', selector: '#more' }, { type: 'scroll', times: 1, waitMs: 200 }],
      timeoutMs: 30_000,
      pageTimeoutMs: 10_000,
      maxHtmlBytes: 8_000_000,
      signal: new AbortController().signal,
    })
    assert.equal(rendered.finalUrl, url)
    assert.match(rendered.html, /折叠区公开内容/)
    assert.match(rendered.html, /style="display: block;"/)
    assert.match(rendered.html, /滚动后加载的条目/)
  } finally {
    server.close()
  }
})

test('Cookie 头按 name=value 拆分，忽略空段与缺等号的段', async () => {
  const { parseCookiePairs } = await import('../packages/web/web-render-chrome/src/index.ts')
  assert.deepEqual(parseCookiePairs('sid=abc; ttwid=xyz; ; broken; k=v=w'), [
    { name: 'sid', value: 'abc' },
    { name: 'ttwid', value: 'xyz' },
    { name: 'k', value: 'v=w' },
  ])
})
