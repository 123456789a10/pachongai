import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import Web, { parseSiteCookies } from '@coridis/web'
import { HttpFetchProvider, decode, isTextual } from '../packages/web/web-fetch-http/src/index.ts'

const signal = new AbortController().signal

function provider(overrides: Partial<{ timeoutMs: number; maxBytes: number }> = {}) {
  return new HttpFetchProvider({
    timeoutMs: overrides.timeoutMs ?? 5_000,
    maxBytes: overrides.maxBytes ?? 1024 * 1024,
    userAgent: 'coridis-test/0.1',
    acceptLanguage: 'zh-CN,zh;q=0.9',
  })
}

/** 用本地构造的响应替换 fetch，避免测试访问网络。 */
function stubFetch(response: () => Response): () => void {
  const original = globalThis.fetch
  globalThis.fetch = (async () => response()) as typeof fetch
  return () => {
    globalThis.fetch = original
  }
}

test('直连返回 HTML 原文与状态码', async () => {
  const restore = stubFetch(
    () =>
      new Response('<html><body><h1>标题</h1></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
  )
  try {
    const result = await provider().fetch({ url: 'https://x.test/' }, signal)
    assert.equal(result.status, 200)
    assert.match(result.text, /标题/)
  } finally {
    restore()
  }
})

test('回报跟随重定向后的真实落点', async () => {
  // 上层靠落点判断是否需要重新过 robots、是否越出计划白名单；
  // 只回报请求地址时，重定向能把内容带到受限制的主机而不被发现
  const server = createServer((req, res) => {
    if (req.url === '/start') {
      res.statusCode = 302
      res.setHeader('location', '/real')
      res.end()
      return
    }
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end('<html><body><p>落点正文</p></body></html>')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const result = await provider().fetch({ url: `${base}/start` }, signal)
    assert.equal(result.url, `${base}/start`)
    assert.equal(result.finalUrl, `${base}/real`)
    assert.match(result.text, /落点正文/)
  } finally {
    server.close()
  }
})

test('GBK 页面按 meta 声明的字符集解码，不出现乱码', async () => {
  // 「中文」的 GBK 编码
  const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])
  const html = Buffer.concat([
    Buffer.from('<html><head><meta charset="gbk"></head><body>'),
    Buffer.from(gbk),
    Buffer.from('</body></html>'),
  ])
  const restore = stubFetch(() => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } }))
  try {
    const result = await provider().fetch({ url: 'https://x.test/' }, signal)
    assert.match(result.text, /中文/)
  } finally {
    restore()
  }
})

test('响应头 charset 优先于 meta', () => {
  const utf8 = new TextEncoder().encode('<meta charset="gbk">中文')
  assert.equal(decode(utf8, 'text/html; charset=utf-8'), '<meta charset="gbk">中文')
})

test('gb2312 与 gbk 都按 gb18030 超集解码', () => {
  const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])
  assert.equal(decode(gbk, 'text/html; charset=gb2312'), '中文')
  assert.equal(decode(gbk, 'text/html; charset=gbk'), '中文')
})

test('二进制响应判为非文本', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])
  assert.equal(isTextual('image/png', png), false)
  assert.equal(isTextual(undefined, png), false, '没有类型时靠 NUL 字节判断')
})

test('octet-stream 但内容是 HTML 时仍按文本处理', () => {
  const html = new TextEncoder().encode('<!doctype html><html></html>')
  assert.equal(isTextual('application/octet-stream', html), true)
})

const PDF_WITH_TEXT = Buffer.from(
  'JVBERi0xLjQKMSAwIG9iaiA8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4gZW5kb2JqCjIgMCBvYmogPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4gZW5kb2JqCjMgMCBvYmogPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAzMDAgMTQ0XSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4gZW5kb2JqCjQgMCBvYmogPDwgL0xlbmd0aCA0NCA+PiBzdHJlYW0KQlQgL0YxIDE4IFRmIDIwIDEwMCBUZCAoSGVsbG8gUERGKSBUaiBFVAplbmRzdHJlYW0gZW5kb2JqCjUgMCBvYmogPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+IGVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyMTcgMDAwMDAgbiAKMDAwMDAwMDMxNyAwMDAwMCBuIAp0cmFpbGVyIDw8IC9Sb290IDEgMCBSIC9TaXplIDYgPj4Kc3RhcnR4cmVmCjM5MgolJUVPRg==',
  'base64',
)

test('PDF 抽文字层作为正文返回，不把二进制塞进上下文', async () => {
  const restore = stubFetch(
    () =>
      new Response(PDF_WITH_TEXT, {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      }),
  )
  try {
    const result = await provider().fetch({ url: 'https://x.test/a.pdf' }, signal)
    assert.match(result.text, /Hello PDF/)
    assert.equal(result.contentType, 'application/pdf')
  } finally {
    restore()
  }
})

test('没有文字层的 PDF 明确报错，不返回空白正文', async () => {
  // 内容流为空的最小 PDF（模拟扫描件没有文字层）
  const emptyPdf = Buffer.from(
    '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R >> endobj\n4 0 obj << /Length 0 >> stream\nendstream endobj\ntrailer << /Root 1 0 R /Size 5 >>\n%%EOF',
  )
  const restore = stubFetch(
    () =>
      new Response(emptyPdf, {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      }),
  )
  try {
    await assert.rejects(() => provider().fetch({ url: 'https://x.test/scan.pdf' }, signal), /没有可提取的文字层/)
  } finally {
    restore()
  }
})

test('图片响应返回 image 字段（base64 原样），text 为空', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])
  const restore = stubFetch(
    () =>
      new Response(png, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
  )
  try {
    const result = await provider().fetch({ url: 'https://x.test/a.png' }, signal)
    assert.equal(result.image?.mediaType, 'image/png')
    assert.equal(result.image?.data, Buffer.from(png).toString('base64'))
    assert.equal(result.text, '')
  } finally {
    restore()
  }
})

test('压缩包等非图片二进制被明确拒绝，不会把二进制塞进上下文', async () => {
  const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01])
  const restore = stubFetch(
    () =>
      new Response(zip, {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      }),
  )
  try {
    await assert.rejects(() => provider().fetch({ url: 'https://x.test/a.zip' }, signal), /压缩包等二进制/)
  } finally {
    restore()
  }
})

test('非 2xx 抛出带状态码的错误', async () => {
  const restore = stubFetch(() => new Response('not found', { status: 404, statusText: 'Not Found' }))
  try {
    await assert.rejects(() => provider().fetch({ url: 'https://x.test/' }, signal), /HTTP 404/)
  } finally {
    restore()
  }
})

test('超过体积上限时中止', async () => {
  const big = new Uint8Array(2048).fill(0x61)
  const restore = stubFetch(() => new Response(big, { status: 200, headers: { 'content-type': 'text/html' } }))
  try {
    await assert.rejects(
      () => provider({ maxBytes: 1024 }).fetch({ url: 'https://x.test/' }, signal),
      /上限/,
    )
  } finally {
    restore()
  }
})

test('注册到 ctx.web 后可作为默认抓取后端', async () => {
  const restore = stubFetch(
    () => new Response('<html><body>直连正文</body></html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  )
  try {
    const ctx = new Context()
    await ctx.plugin(Web, { fetchProvider: 'http' })
    ctx.web.registerFetchProvider(provider())
    const result = await ctx.web.fetch({ url: 'https://x.test/' }, signal)
    assert.match(result.text, /直连正文/)
  } finally {
    restore()
  }
})

test('gzip 压缩的站点地图按文本解压后返回', async () => {
  const xml = '<urlset><url><loc>https://x.test/a</loc></url></urlset>'
  const gz = gzipSync(Buffer.from(xml))
  const restore = stubFetch(
    () => new Response(gz, { status: 200, headers: { 'content-type': 'application/gzip' } }),
  )
  try {
    const result = await provider().fetch({ url: 'https://x.test/sitemap.xml.gz' }, signal)
    assert.match(result.text, /https:\/\/x\.test\/a/)
  } finally {
    restore()
  }
})

test('站点 Cookie 只发给命中域名的 HTTPS 地址，且按点边界匹配', async () => {
  const restore = stubFetch(
    () => new Response('<html><body>已登录页</body></html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  )
  try {
    const cookies = parseSiteCookies(JSON.stringify({
      'douyin.com': 'sessionid=SECRET',
      'api.douyin.com': 'sessionid=API',
    }))
    const hooked = new HttpFetchProvider({
      timeoutMs: 5_000,
      maxBytes: 1024 * 1024,
      userAgent: 'coridis-test/0.1',
      acceptLanguage: 'zh-CN',
      siteCookies: cookies,
    })
    const seen: Array<string | undefined> = []
    const original = globalThis.fetch
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      seen.push((init.headers as Record<string, string>)['cookie'])
      return new Response('<html>ok</html>', { status: 200, headers: { 'content-type': 'text/html' } })
    }) as typeof fetch
    try {
      await hooked.fetch({ url: 'https://www.douyin.com/u' }, signal)
      await hooked.fetch({ url: 'https://api.douyin.com/v' }, signal)
      await hooked.fetch({ url: 'https://evil-douyin.com/u' }, signal)
      await hooked.fetch({ url: 'http://www.douyin.com/u' }, signal)
      assert.deepEqual(seen, ['sessionid=SECRET', 'sessionid=API', undefined, undefined])
    } finally {
      globalThis.fetch = original
    }
  } finally {
    restore()
  }
})

test('站内重定向的落点仍携带同一站点 Cookie', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/start') {
      res.statusCode = 302
      res.setHeader('location', '/landing')
      res.end()
      return
    }
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end(`<html><body>cookie=${req.headers.cookie ?? 'none'}</body></html>`)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const hooked = new HttpFetchProvider({
      timeoutMs: 5_000,
      maxBytes: 1024 * 1024,
      userAgent: 'coridis-test/0.1',
      acceptLanguage: 'zh-CN',
      siteCookies: parseSiteCookies(JSON.stringify({ '127.0.0.1': 'sid=SECRET' })),
    })
    const result = await hooked.fetch({ url: `${base}/start` }, signal)
    assert.equal(result.finalUrl, `${base}/landing`)
    assert.match(result.text, /cookie=sid=SECRET/)
  } finally {
    server.close()
  }
})

test('重定向到不匹配域名的地址时不带 Cookie', async () => {
  const original = globalThis.fetch
  const seen: Array<string | undefined> = []
  let call = 0
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push((init.headers as Record<string, string>)['cookie'])
    call += 1
    if (call === 1) {
      return new Response(null, { status: 302, headers: { location: 'https://other.test/x' } })
    }
    return new Response('<html>ok</html>', { status: 200, headers: { 'content-type': 'text/html' } })
  }) as typeof fetch
  try {
    const hooked = new HttpFetchProvider({
      timeoutMs: 5_000,
      maxBytes: 1024 * 1024,
      userAgent: 'coridis-test/0.1',
      acceptLanguage: 'zh-CN',
      siteCookies: parseSiteCookies(JSON.stringify({ 'douyin.com': 'sid=SECRET' })),
    })
    await hooked.fetch({ url: 'https://www.douyin.com/start' }, signal)
    assert.deepEqual(seen, ['sid=SECRET', undefined])
  } finally {
    globalThis.fetch = original
  }
})

test('站点 Cookie 配置非法时一个都不带，不把凭据发给猜出来的主机', async () => {
  assert.deepEqual(parseSiteCookies(undefined), [])
  assert.deepEqual(parseSiteCookies('not-json'), [])
  assert.deepEqual(parseSiteCookies('["a"]'), [])
  assert.deepEqual(parseSiteCookies('{"a.com": 1}'), [])
})

test('请求带同源 Referer：新浪图床对类浏览器 UA 无 Referer 回 403', async () => {
  const original = globalThis.fetch
  const seen: Array<string | undefined> = []
  let call = 0
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    seen.push((init.headers as Record<string, string>).referer)
    call += 1
    if (call === 1) {
      return new Response(null, { status: 302, headers: { location: 'https://other.test/middle/a.jpg' } })
    }
    return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
      status: 200,
      headers: { 'content-type': 'image/png' },
    })
  }) as typeof fetch
  try {
    const hooked = new HttpFetchProvider({
      timeoutMs: 5_000,
      maxBytes: 1024 * 1024,
      userAgent: 'Mozilla/5.0 (compatible; coridis-test/0.1)',
      acceptLanguage: 'zh-CN',
    })
    await hooked.fetch({ url: 'https://wx1.sinaimg.cn/middle/a.jpg' }, signal)
    // 每一跳用当前地址的同源 Referer，跨域跳转不会把原站地址带给第三方
    assert.deepEqual(seen, ['https://wx1.sinaimg.cn/', 'https://other.test/'])
  } finally {
    globalThis.fetch = original
  }
})
