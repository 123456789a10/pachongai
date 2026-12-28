import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@coridis/html'
import type { WebFetchProvider } from '@coridis/web'
import ToolsPlugin from '@coridis/tools'
import WebPlugin from '../packages/web/web/src/index.ts'
import RobotsPlugin from '../packages/web/robots/src/index.ts'
import CheerioParser from '../packages/html/html-cheerio/src/index.ts'
import { apply as applyWebTool, largerImageUrl, isImageUrl, douyinProfileUrl, looksLikeModelReasoning } from '../packages/web/tool-web/src/index.ts'
import LlmRuntime from '@coridis/llm'
import { isAuxiliary } from '@coridis/llm'

/** 只返回固定内容的抓取后端，避免测试依赖网络与 Chrome。 */
function stubProvider(result: {
  text: string
  contentType?: string
  image?: { mediaType: string; data: string }
}): WebFetchProvider {
  return {
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({ url: request.url, status: 200, ...result }),
  }
}

interface Setup {
  register: (provider: WebFetchProvider) => void
  run: (args: string | { url: string; format?: string; provider?: string }) => Promise<string>
}

/** 装配真实的 web 接缝、robots 与 cheerio 解析，只把抓取后端换成固定内容。 */
async function setup(options: { respectRobots?: boolean } = {}): Promise<Setup> {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: options.respectRobots ?? false })

  return {
    register: (provider) => {
      ctx.web.registerFetchProvider(provider)
    },
    run: async (args) => {
      const arguments_ = typeof args === 'string' ? { url: args } : args
      const outcome = await ctx.tools.execute([{ id: 'c1', name: 'web_fetch', arguments: arguments_ }], {})
      return String(outcome[0]?.content ?? '')
    },
  }
}

test('渲染后端交回的 HTML 先转成正文，再交给模型', async () => {
  const { register, run } = await setup()
  register(stubProvider({
    contentType: 'text/html; rendered',
    text: '<!doctype html><html><head><title>示例页</title></head><body><div>正文第一段 正文第二段</div></body></html>',
  }))

  const content = await run('https://example.com/')
  assert.match(content, /^HTTP 200/)
  assert.match(content, /示例页/)
  assert.match(content, /正文第一段/)
  assert.ok(!content.includes('<div>'), content)
})

test('Markdown 正文原样返回，不进 HTML 清洗', async () => {
  const { register, run } = await setup()
  register(stubProvider({ contentType: 'text/markdown', text: '# 标题\n\n正文' }))

  const content = await run('https://example.com/a')
  assert.match(content, /# 标题/)
})

test('缺少 content-type 时按开头标签判断是否为 HTML', async () => {
  const { register, run } = await setup()
  register(stubProvider({ text: '<html><body><p>清洗后的正文</p></body></html>' }))

  const content = await run('https://example.com/')
  assert.match(content, /清洗后的正文/)
  assert.ok(!content.includes('<p>'), content)
})

test('robots 拒绝时说明命中的规则，并指出可走的合规路径', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: true })

  // 不发网络请求：直接替换判定结果，验证的是工具在拒绝时的措辞
  ctx.robots.check = async () => ({
    allowed: false,
    reason: 'disallowed',
    pattern: '/down.php',
    robotsUrl: 'https://example.com/robots.txt',
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/down.php?x' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.match(content, /命中规则 \/down\.php/)
  assert.match(content, /不会绕过/)
  assert.match(content, /分类页/)
})

test('format=outline 返回结构骨架，供模型挑选择器', async () => {
  const { register, run } = await setup()
  const items = Array.from({ length: 8 }, (_, i) => `<div class="post"><h3 class="entry-title"><a href="/a${i}">条目${i}</a></h3></div>`).join('')
  register(stubProvider({ contentType: 'text/html', text: `<html><body><div class="list">${items}</div></body></html>` }))

  const content = await run({ url: 'https://example.com/list', format: 'outline' })
  assert.match(content, /结构骨架/)
  assert.match(content, /div\.list/)
  assert.match(content, /div\.post[\s\S]*× 8/)
  // 折叠成一行，不把 8 条条目各列一遍
  assert.equal(content.split('\n').filter((line) => line.includes('div.post')).length, 1, content)
})

test('outline 直接向渲染后端要 HTML，不做注定没用的正文抓取', async () => {
  const { register, run } = await setup()
  let plainCalls = 0
  register({
    id: 'stub',
    available: () => true,
    fetch: async (request) => {
      plainCalls += 1
      return { url: request.url, status: 200, contentType: 'text/markdown', text: '已经是正文了' }
    },
  })
  register({
    id: 'chrome',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'text/html',
      text: '<body><ul class="list"><li class="row">一条</li><li class="row">两条</li></ul></body>',
    }),
  })

  const content = await run({ url: 'https://example.com/list', format: 'outline' })
  assert.match(content, /ul\.list/)
  assert.match(content, /li\.row/)
  assert.equal(plainCalls, 0, '不该先向默认后端抓正文')
})

test('outline 在 Chrome 缺席时改用其他能产出 HTML 的后端', async () => {
  const { register, run } = await setup()
  const asked: string[] = []
  register({
    id: 'stub',
    available: () => true,
    fetch: async (request) => {
      asked.push('stub')
      return { url: request.url, status: 200, contentType: 'text/markdown', text: '已经是正文了' }
    },
  })
  register({
    id: 'firecrawl',
    available: () => true,
    fetch: async (request) => {
      asked.push(`firecrawl:${request.format ?? 'none'}`)
      const cards = Array.from({ length: 6 }, (_, i) => `<div class="card">第${i}条</div>`).join('')
      return {
        url: request.url,
        status: 200,
        contentType: 'text/html',
        text: `<body><div class="grid">${cards}</div></body>`,
      }
    },
  })

  const content = await run({ url: 'https://example.com/list', format: 'outline' })
  assert.match(content, /div\.grid/)
  assert.match(content, /div\.card[\s\S]*× 6/)
  // 后端按 format=html 被问，且不先向只回正文的后端白跑一次
  assert.deepEqual(asked, ['firecrawl:html'])
})

test('没有后端能产出 HTML 时，错误里说明原因', async () => {
  const { register, run } = await setup()
  register({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({ url: request.url, status: 200, contentType: 'text/markdown', text: '正文' }),
  })
  const content = await run({ url: 'https://example.com/list', format: 'outline' })
  assert.match(content, /结构骨架需要 HTML/)
  assert.match(content, /只返回了 text\/markdown/)
})

test('同一地址第二次抓取只回指针，不重复交回正文', async () => {
  const { register, run } = await setup()
  register(stubProvider({ contentType: 'text/markdown', text: '很长的正文'.repeat(200) }))

  const first = await run('https://example.com/a')
  const second = await run('https://example.com/a')

  assert.match(first, /很长的正文/)
  assert.match(second, /本轮已抓过/)
  assert.ok(!second.includes('很长的正文'), '重复的正文不该再进一次上下文')
})

test('不同地址各自交回正文', async () => {
  const { register, run } = await setup()
  register(stubProvider({ contentType: 'text/markdown', text: '正文内容' }))

  assert.match(await run('https://example.com/a'), /正文内容/)
  assert.match(await run('https://example.com/b'), /正文内容/)
})

test('robots 拒绝时明确说重复请求同一地址仍会被拒', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: true })
  ctx.robots.check = async () => ({ allowed: false, reason: 'disallowed', pattern: '/down.php' })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/down.php' } }],
    {},
  )
  assert.match(String(outcome[0]?.content ?? ''), /重复请求同一地址只会再次被拒/)
})

test('整站被 robots 禁止时提示不要换该站其他地址重试，并广播站点', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: true })
  ctx.robots.check = async () => ({
    allowed: false,
    reason: 'disallowed',
    pattern: '/',
    robotsUrl: 'https://www.zhihu.com/robots.txt',
  })
  const seen: string[] = []
  ctx.on('web/site-disallowed', (host) => seen.push(host))

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://www.zhihu.com/people/MarryMea' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.match(content, /整站禁止抓取/)
  assert.match(content, /不要换该站的其他地址重试/)
  assert.deepEqual(seen, ['www.zhihu.com'])
})

test('Cloudflare 挑战页判为拦截，不当成正文交回', async () => {
  const { register, run } = await setup()
  register(
    stubProvider({
      contentType: 'text/html',
      text:
        '<html><head><title>请稍候…</title></head><body>' +
        '<p>whc.unesco.org 正在进行安全验证</p>' +
        '<p>本网站使用安全服务防护恶意自动程序。</p>' +
        '<p>Enable JavaScript and cookies to continue</p></body></html>',
    }),
  )

  const content = await run('https://whc.unesco.org/en/list/1714')
  assert.match(content, /抓取被站点拦截/)
  assert.match(content, /不会绕过/)
  assert.match(content, /重试同一地址仍会被拦/)
  assert.doesNotMatch(content, /HTTP 200/)
})

test('被拦截后重复抓同一地址只回指针，不再重抓一次', async () => {
  let calls = 0
  const { register, run } = await setup()
  register({
    id: 'stub',
    available: () => true,
    fetch: async (request) => {
      calls += 1
      return {
        url: request.url,
        status: 200,
        contentType: 'text/html',
        text: '<html><body><p>正在进行安全验证</p></body></html>',
      }
    },
  })

  await run('https://example.com/blocked')
  const second = await run('https://example.com/blocked')

  assert.equal(calls, 1, '被拦截的地址不该再请求一次')
  assert.match(second, /本轮已抓过/)
  assert.match(second, /不会变/)
})

test('抓过的地址第二次连请求都不发，直接回指针', async () => {
  let calls = 0
  const { register, run } = await setup()
  register({
    id: 'stub',
    available: () => true,
    fetch: async (request) => {
      calls += 1
      return { url: request.url, status: 200, contentType: 'text/markdown', text: '正文内容' }
    },
  })

  await run('https://example.com/a')
  await run('https://example.com/a')

  assert.equal(calls, 1)
})

test('重定向到 robots 不允许的落点时，不交回落点正文', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: true })

  // 原地址允许，落点被 robots 拒绝：判定按地址区分，才能验证是否重判了落点
  ctx.robots.check = async (url: string) => ({
    allowed: !url.startsWith('https://blocked.test/'),
    reason: 'disallowed',
    pattern: '/private',
    robotsUrl: 'https://blocked.test/robots.txt',
  })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      finalUrl: 'https://blocked.test/private/page',
      status: 200,
      contentType: 'text/html',
      text: '<html><body><p>不该交出去的正文</p></body></html>',
    }),
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/go' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.match(content, /被重定向到 https:\/\/blocked\.test\/private\/page/)
  assert.match(content, /robots\.txt 拒绝该落点/)
  assert.doesNotMatch(content, /不该交出去的正文/)
})

test('web_fetch 把 JSON-LD 结构化数据附在正文之后', async () => {
  const { register, run } = await setup()
  register(stubProvider({
    contentType: 'text/html',
    text: `<!doctype html><html><head><title>文章</title>
<script type="application/ld+json">{"@type":"NewsArticle","headline":"标题","datePublished":"2026-12-01"}</script>
</head><body><nav><a href="/">首页</a></nav><article><p>正文段落</p></article></body></html>`,
  }))

  const content = await run('https://example.com/news/1')
  assert.match(content, /正文段落/)
  assert.match(content, /\[结构化数据 JSON-LD\]/)
  assert.match(content, /"headline":"标题"/)
  assert.ok(!content.includes('首页'), content)
})

test('web_fetch 在正文后附 [页面图片] 清单：解析为绝对地址并去重，带图注', async () => {
  const { register, run } = await setup()
  register(stubProvider({
    contentType: 'text/html',
    text: `<!doctype html><html><head><title>榜单</title></head><body><article>
<p>本期榜单明细以图片形式发布，请查看下方长图。</p>
<img src="/upload/bangdan.jpg">
<img src="https://cdn.example.com/upload/bangdan.jpg">
<img data-src="/upload/bangdan2.jpg" src="/placeholder.gif">
<figure><img src="/upload/accuracy.png"><figcaption>Accuracy with L2 regularization or weight decay</figcaption></figure>
</article></body></html>`,
  }))

  const content = await run('https://example.com/rank')
  assert.match(content, /\[页面图片\]/)
  assert.match(content, /- https:\/\/example\.com\/upload\/bangdan\.jpg/)
  assert.match(content, /- https:\/\/example\.com\/upload\/bangdan2\.jpg/)
  assert.match(content, /- https:\/\/cdn\.example\.com\/upload\/bangdan\.jpg/)
  assert.match(content, /- https:\/\/example\.com\/upload\/accuracy\.png（图注：Accuracy with L2 regularization or weight decay）/)
  assert.match(content, /web_fetch 打开上面的图片地址/)
  // 图片地址不计入空壳判定用的正文长度：清单放在正文之后，正文仍是正文本身
  assert.ok(content.indexOf('[页面图片]') > content.indexOf('本期榜单明细'))
})

test('抓取图片地址时调用当前模型识图，把图中文字作为正文返回', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })

  const requests: unknown[] = []
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* (request) {
      requests.push(request)
      yield { type: 'text-delta', text: '1. 来偷浮生的半日闲\n2. 一起喝杯红茶拿铁' }
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'image/jpeg',
      text: '',
      image: { mediaType: 'image/jpeg', data: 'AAAA' },
    }),
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/a.jpg' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.match(content, /图片，已用当前模型识别图中文字/)
  assert.match(content, /来偷浮生的半日闲/)

  assert.equal(requests.length, 1)
  const sent = requests[0] as {
    provider: string
    maxTokens?: number
    messages: Array<{ role: string; content: Array<{ type: string; text?: string }> }>
  }
  assert.equal(sent.provider, 'fake')
  assert.equal(sent.maxTokens, 2048)
  const parts = sent.messages[0]!.content
  assert.equal(parts[0]!.type, 'text')
  assert.match(parts[0]!.text ?? '', /转写图片中的所有文字/)
  assert.ok(parts.some((part) => part.type === 'image'), JSON.stringify(parts))
  assert.equal(isAuxiliary(sent as never), true, '识图请求应打辅助标记，不进入主线增量')
})

test('recognizeImages=false 时不调用模型，明确说明未识图', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })
  let called = false
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* () {
      called = true
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false, recognizeImages: false })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'image/png',
      text: '',
      image: { mediaType: 'image/png', data: 'AAAA' },
    }),
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/a.png' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.match(content, /识图已关闭/)
  assert.equal(called, false)
})

test('format=outline 遇到图片时明确提示改用 text', async () => {
  const { register, run } = await setup()
  register(stubProvider({
    contentType: 'image/png',
    text: '',
    image: { mediaType: 'image/png', data: 'AAAA' },
  }))

  const content = await run({ url: 'https://example.com/a.png', format: 'outline' })
  assert.match(content, /没有可画的结构骨架/)
  assert.match(content, /format=text/)
})

test('识图沿用当前会话的 provider 与模型，而不是默认 provider', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'default' })

  const requests: Array<{ provider: string; model: string }> = []
  ctx.llm.registerAdapter({
    provider: 'session',
    stream: async function* (request) {
      requests.push(request)
      yield { type: 'text-delta', text: '图中文字' }
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'image/png',
      text: '',
      image: { mediaType: 'image/png', data: 'AAAA' },
    }),
  })
  ctx.emit('agent/status', { provider: 'session', model: 'session-model' } as never, 'running')

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/a.png' } }],
    {},
  )
  assert.match(String(outcome[0]?.content ?? ''), /图中文字/)
  assert.equal(requests.length, 1)
  assert.equal(requests[0]!.provider, 'session')
  assert.equal(requests[0]!.model, 'session-model')
})

test('YouTube 的 Error 401 错误页判为失败，不当成正文交回', async () => {
  const { register, run } = await setup()
  register(stubProvider({
    contentType: 'text/markdown',
    text:
      'Error 401 (Bad Request)!!1\n\n**401.** That’s an error.\n\n' +
      'The server cannot process the request because it is malformed. It should not be retried. That’s all we know.',
  }))

  const content = await run('https://www.youtube.com/@NGCTaiwan/videos')
  assert.match(content, /抓取失败：站点返回的是错误页/)
  assert.match(content, /重试同一地址通常仍是同一错误页/)
  assert.doesNotMatch(content, /^HTTP 200/)
})

test('带 401 片段但正文有实际结果的搜索页不判为错误页', async () => {
  const { register, run } = await setup()
  const rows = Array.from({ length: 40 }, (_, i) => `- 视频 ${i} 《台灣菁英戰士：陸戰蛙人》 9.8M views`).join('\n')
  register(stubProvider({
    contentType: 'text/markdown',
    text: `Error 401 (Bad Request)!!1\n\n**401.** That’s an error.\n\n${rows}`,
  }))

  const content = await run('https://www.youtube.com/@NGCTaiwan/search?query=蛙人')
  assert.match(content, /^HTTP 200/)
  assert.match(content, /陸戰蛙人/)
})

test('robots 暂时读不到时说明不是站点禁止，优先换来源而不是反复重试', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: true })
  ctx.robots.check = async () => ({
    allowed: false,
    reason: 'robots-unavailable',
    robotsUrl: 'https://www.youtube.com/robots.txt',
  })
  const seen: string[] = []
  ctx.on('web/site-disallowed', (host) => seen.push(host))

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://www.youtube.com/@ourislandTAIWAN/videos' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.match(content, /暂时无法读取该站点的 robots\.txt/)
  assert.match(content, /不代表站点禁止抓取/)
  assert.match(content, /先用 web_search 找其他来源/)
  assert.match(content, /不要在本轮反复重试同一地址/)
  assert.doesNotMatch(content, /重复请求同一地址只会再次被拒/)
  assert.deepEqual(seen, [])
})

test('Cloudflare R2 的 Error 404 页面与 Page Not Found 判为错误页', async () => {
  const { register, run } = await setup()
  register(stubProvider({
    contentType: 'text/markdown',
    text:
      '# Error 404\n\n### Object not found\n\nThis object does not exist or is not publicly accessible at this\n' +
      "URL. Check the URL of the object that you're looking for or contact\nthe owner to enable Public access.",
  }))

  const r2 = await run('https://us.youtubers.me/ngc-taiwan/youtube-most-viewed-videos')
  assert.match(r2, /抓取失败：站点返回的是错误页/)
  assert.doesNotMatch(r2, /^HTTP 200/)

  const { register: register2, run: run2 } = await setup()
  register2(stubProvider({
    contentType: 'text/markdown',
    text:
      "# Page Not Found\n\nThe page you're looking for does not exist, but you can check out one of the creators " +
      'below or go [home](https://www.viewstats.com/).\n\n' +
      Array.from({ length: 10 }, (_, i) => `[![avatar](https://example.com/a${i}.png)\\\n**Creator ${i}**\\\n@c${i}\\\n1.2M subscribers]`).join(' '),
  }))

  const notFound = await run2('https://www.viewstats.com/@ourislandTAIWAN/top-videos')
  assert.match(notFound, /抓取失败：站点返回的是错误页/)
  assert.doesNotMatch(notFound, /^HTTP 200/)
})

test('开头就是 Page Not Found 的长错误页（附带推荐卡片）也判为错误页', async () => {
  const { register, run } = await setup()
  register(stubProvider({
    contentType: 'text/markdown',
    text:
      "# Page Not Found\n\nThe page you're looking for does not exist, but you can check out one of the creators " +
      'below or go [home](https://www.viewstats.com/).\n\n' +
      Array.from(
        { length: 12 },
        (_, i) =>
          `[![Creator ${i} avatar](https://yt3.ggpht.com/very-long-avatar-url-${i}-s800-c-k-c0x00ffffff-no-rj)](https://www.viewstats.com/@creator${i}/channelytics) ` +
          `**Creator ${i} Channel** @creator${i} 1.2M subscribers`,
      ).join(' '),
  }))

  const content = await run('https://www.viewstats.com/@example/top-videos')
  assert.match(content, /抓取失败：站点返回的是错误页/)
  assert.doesNotMatch(content, /^HTTP 200/)
})

test('默认后端失败时把其余候选后端都试一遍，而不是只试第一个', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: false })

  const order: string[] = []
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async () => {
      order.push('stub')
      throw new Error('直连 403')
    },
  })
  ctx.web.registerFetchProvider({
    id: 'firecrawl',
    available: () => true,
    fetch: async () => {
      order.push('firecrawl')
      throw new Error('额度耗尽')
    },
  })
  ctx.web.registerFetchProvider({
    id: 'chrome',
    available: () => true,
    fetch: async (request) => {
      order.push('chrome')
      return {
        url: request.url,
        status: 200,
        contentType: 'text/html',
        text: `<html><body><article>${'本机渲染正文。'.repeat(40)}</article></body></html>`,
      }
    },
  })

  const content = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/list' } }],
    {},
  ).then((outcome) => String(outcome[0]?.content ?? ''))

  assert.deepEqual(order, ['stub', 'firecrawl', 'chrome'])
  assert.match(content, /本机渲染正文/)
  assert.match(content, /已改用 chrome 重抓/)
})

test('本轮内直连失败的同一主机，后续地址直接走升级后端，不再重复等直连', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'http' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: false })

  const calls: string[] = []
  ctx.web.registerFetchProvider({
    id: 'http',
    available: () => true,
    fetch: async () => {
      calls.push('http')
      throw new Error('直连 403')
    },
  })
  ctx.web.registerFetchProvider({
    id: 'firecrawl',
    available: () => true,
    fetch: async (request) => {
      calls.push('firecrawl')
      return {
        url: request.url,
        status: 200,
        contentType: 'text/html',
        text: `<html><body><article>${'统计页正文。'.repeat(60)} 当前地址 ${request.url}</article></body></html>`,
      }
    },
  })

  const run = (url: string) =>
    ctx.tools.execute([{ id: 'c1', name: 'web_fetch', arguments: { url } }], {}).then((o) => String(o[0]?.content ?? ''))

  const first = await run('https://vidiq.com/youtube-stats/channel/@a/')
  assert.match(first, /已改用 firecrawl 重抓/)
  assert.deepEqual(calls, ['http', 'firecrawl'])

  const second = await run('https://vidiq.com/youtube-stats/channel/@b/')
  assert.match(second, /已改用 firecrawl 重抓/)
  assert.deepEqual(calls, ['http', 'firecrawl', 'firecrawl'], '同一主机直连已失败过，第二次应跳过直连')

  // 其他主机不受影响，仍先试直连
  const other = await run('https://example.com/page')
  assert.deepEqual(calls, ['http', 'firecrawl', 'firecrawl', 'http', 'firecrawl'])
  assert.match(other, /已改用 firecrawl 重抓/)
})

test('工具超时回执明确说明是抓取超时，而不是笼统的中止', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: false, timeoutMs: 80 })

  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (_request, signal) => {
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
      throw new Error('The operation was aborted')
    },
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://slow.example.com/' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.equal(outcome[0]?.isError, true, content)
  assert.match(content, /抓取超时/)
  assert.match(content, /不要立刻重抓同一地址/)
})

test('子后端自身的超时错误归一成中文回执，不把英文原文透传给模型', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: false, timeoutMs: 30_000 })

  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async () => {
      throw new Error('The operation was aborted due to timeout')
    },
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://slow.example.com/page' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.equal(outcome[0]?.isError, true, content)
  assert.match(content, /抓取超时/)
  assert.doesNotMatch(content, /The operation was aborted/)
  assert.match(content, /不要立刻重抓同一地址/)
})

test('PDF 下载超时单独说明不要整份重下，改抓摘要或 HTML 页面', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: false, timeoutMs: 30_000 })

  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async () => {
      const error = new Error('The operation was aborted due to timeout')
      error.name = 'TimeoutError'
      throw error
    },
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/report.pdf' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.equal(outcome[0]?.isError, true, content)
  assert.match(content, /抓取超时/)
  assert.match(content, /该地址是 PDF/)
  assert.match(content, /不要重新下载同一地址/)
})

test('显式指定 provider 重抓同一地址不受默认抓取的去重记录影响', async () => {
  let stubCalls = 0
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: false })
  ctx.web.registerFetchProvider(stubProvider({
    contentType: 'text/markdown',
    text: '# 频道首页\n\n最新视频列表与简介，正文内容充足。'.repeat(30),
  }))
  ctx.web.registerFetchProvider({
    id: 'firecrawl',
    available: () => true,
    fetch: async (request) => {
      stubCalls += 1
      return {
        url: request.url,
        status: 200,
        contentType: 'text/markdown',
        text: '# 统计页\n\n播放量最高：陆战蛙人 9.8M views',
      }
    },
  })

  const call = (args: Record<string, unknown>) =>
    ctx.tools.execute([{ id: 'c1', name: 'web_fetch', arguments: args }], {}).then((o) => String(o[0]?.content ?? ''))

  const first = await call({ url: 'https://vidiq.com/youtube-stats/channel/@ngctaiwan/' })
  assert.match(first, /频道首页/)
  const second = await call({ url: 'https://vidiq.com/youtube-stats/channel/@ngctaiwan/', provider: 'firecrawl' })
  assert.match(second, /陆战蛙人/)
  assert.ok(!second.includes('本轮已抓过'))
  assert.equal(stubCalls, 1)

  const again = await call({ url: 'https://vidiq.com/youtube-stats/channel/@ngctaiwan/', provider: 'firecrawl' })
  assert.match(again, /本轮已抓过/)
  assert.equal(stubCalls, 1)
})

test("largerImageUrl 把新浪图床缩略图路径换成 mw690，其余地址原样放弃", () => {
  assert.equal(
    largerImageUrl("http://wx1.sinaimg.cn/middle/0084IxUXly1ijlfivy7c4j30u01hctrx.jpg"),
    "http://wx1.sinaimg.cn/mw690/0084IxUXly1ijlfivy7c4j30u01hctrx.jpg",
  )
  assert.equal(
    largerImageUrl("https://wx2.sinaimg.cn/thumbnail/abc.jpg"),
    "https://wx2.sinaimg.cn/mw690/abc.jpg",
  )
  assert.equal(largerImageUrl("https://wx1.sinaimg.cn/mw690/abc.jpg"), undefined)
  assert.equal(largerImageUrl("https://wx1.sinaimg.cn/large/abc.jpg"), undefined)
  assert.equal(largerImageUrl("https://example.com/middle/abc.jpg"), undefined)
});

test('抓取图床缩略图时自动改抓 mw690 大图再识图', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })

  const seenUrls: string[] = []
  const imageParts: Array<{ data: string }> = []
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* (request) {
      const content = (request as {
        messages: Array<{ content: Array<{ type: string; data?: string }> }>
      }).messages[0]!.content
      imageParts.push(content.find((part) => part.type === 'image') as { data: string })
      yield { type: 'text-delta', text: '来自宇宙的锦鲤' }
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => {
      seenUrls.push(request.url)
      const small = request.url.includes('/middle/')
      return {
        url: request.url,
        status: 200,
        contentType: 'image/jpeg',
        text: '',
        image: { mediaType: 'image/jpeg', data: small ? 'AAAA' : 'AAAA'.repeat(10) },
      }
    },
  })

  const outcome = await ctx.tools.execute(
    [{
      id: 'c1',
      name: 'web_fetch',
      arguments: { url: 'http://wx1.sinaimg.cn/middle/0084IxUXly1ijlfivy7c4j30u01hctrx.jpg' },
    }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.match(content, /来自宇宙的锦鲤/)
  assert.deepEqual(seenUrls, [
    'http://wx1.sinaimg.cn/middle/0084IxUXly1ijlfivy7c4j30u01hctrx.jpg',
    'http://wx1.sinaimg.cn/mw690/0084IxUXly1ijlfivy7c4j30u01hctrx.jpg',
  ])
  assert.equal(imageParts[0]!.data, 'AAAA'.repeat(10), '识图应使用大图字节')
})

test('大图抓不到或更小时保留缩略图识图', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })

  const imageParts: Array<{ data: string }> = []
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* (request) {
      const content = (request as {
        messages: Array<{ content: Array<{ type: string; data?: string }> }>
      }).messages[0]!.content
      imageParts.push(content.find((part) => part.type === 'image') as { data: string })
      yield { type: 'text-delta', text: '图中文字' }
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => {
      if (request.url.includes('/mw690/')) throw new Error('404')
      return {
        url: request.url,
        status: 200,
        contentType: 'image/jpeg',
        text: '',
        image: { mediaType: 'image/jpeg', data: 'AAAA' },
      }
    },
  })

  const outcome = await ctx.tools.execute(
    [{
      id: 'c1',
      name: 'web_fetch',
      arguments: { url: 'http://wx1.sinaimg.cn/middle/abc.jpg' },
    }],
    {},
  )
  assert.match(String(outcome[0]?.content ?? ''), /图中文字/)
  assert.equal(imageParts[0]!.data, 'AAAA')
})

test('识图超时按 recognizeTimeoutMs 计时，不共用 timeoutMs', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })

  let aborted = false
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* (_request, signal) {
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => {
          aborted = true
          resolve()
        })
      })
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false, timeoutMs: 30_000, recognizeTimeoutMs: 50 })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'image/png',
      text: '',
      image: { mediaType: 'image/png', data: 'AAAA' },
    }),
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/a.png' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.equal(aborted, true, '识图请求应在 recognizeTimeoutMs 后取消')
  assert.equal(outcome[0]?.isError, true, content)
})

test('识图不受抓取工具超时限制，耗时超过 timeoutMs 仍能完成', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })

  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* (_request, signal) {
      assert.equal(signal.aborted, false, '识图不应跟着抓取的 timeoutMs 一起中止')
      await new Promise((resolve) => setTimeout(resolve, 120))
      yield { type: 'text-delta', text: '图中文字' }
      yield { type: 'finish', reason: 'stop' }
    },
  })
  // 抓取超时 50ms 比识图耗时 120ms 短：识图独立计时，应按 recognizeTimeoutMs 完成
  applyWebTool(ctx, { fetch: true, respectRobots: false, timeoutMs: 50, recognizeTimeoutMs: 5_000 })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'image/png',
      text: '',
      image: { mediaType: 'image/png', data: 'AAAA' },
    }),
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/a.png' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.equal(outcome[0]?.isError, undefined, content)
  assert.match(content, /图中文字/)
})

test('识图在总预算内最多试两次，两次都没有文字结果时说明图片已抓到可重试', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })

  let calls = 0
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* () {
      calls += 1
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false, recognizeTimeoutMs: 100 })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'image/png',
      text: '',
      image: { mediaType: 'image/png', data: 'AAAA' },
    }),
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/a.png' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.equal(calls, 2)
  assert.equal(outcome[0]?.isError, true, content)
  assert.match(content, /图片已成功抓取/)
  assert.match(content, /本轮先不要立刻重抓同一图片地址/)
  assert.match(content, /稍后对同一图片地址再次调用 web_fetch/)
})

test('识图失败后同一轮再次请求同一图片地址不再重新识图，直接回指针', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })

  let calls = 0
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* () {
      calls += 1
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false, recognizeTimeoutMs: 100 })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'image/png',
      text: '',
      image: { mediaType: 'image/png', data: 'AAAA' },
    }),
  })

  const call = () =>
    ctx.tools.execute([{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/a.png' } }], {})

  const first = await call()
  assert.equal(first[0]?.isError, true)
  assert.equal(calls, 2)
  const second = await call()
  const content = String(second[0]?.content ?? '')
  assert.match(content, /该地址本轮已抓过/)
  assert.equal(calls, 2)
})

test('识图每次尝试用完剩余预算，等满就结束不再重试', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })

  const timeouts: number[] = []
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* (_request, signal) {
      const started = Date.now()
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', () => resolve(), { once: true })
      })
      timeouts.push(Date.now() - started)
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false, timeoutMs: 30_000, recognizeTimeoutMs: 1000 })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'image/png',
      text: '',
      image: { mediaType: 'image/png', data: 'AAAA' },
    }),
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/a.png' } }],
    {},
  )
  assert.equal(outcome[0]?.isError, true)
  assert.equal(timeouts.length, 1, '等到超时后剩余预算已用完，不再重试')
  assert.ok(timeouts[0]! >= 900, `首次应等待接近全部识图预算，实际 ${timeouts[0]}ms`)
})

test('识图第一次快速失败时用剩余预算再试一次', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })

  const timeouts: number[] = []
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* (_request, signal) {
      const started = Date.now()
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 200)
      })
      timeouts.push(Date.now() - started)
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false, timeoutMs: 30_000, recognizeTimeoutMs: 1000 })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'image/png',
      text: '',
      image: { mediaType: 'image/png', data: 'AAAA' },
    }),
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/a.png' } }],
    {},
  )
  assert.equal(outcome[0]?.isError, true)
  assert.equal(timeouts.length, 2)
  assert.ok(timeouts[0]! < 400, `第一次应很快返回，实际 ${timeouts[0]}ms`)
  assert.ok(timeouts[1]! < 1000, `第二次应只用剩余预算，实际 ${timeouts[1]}ms`)
})

test('识图第一次没有返回文字时会自动重试一次，成功即正常返回', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })

  let calls = 0
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* () {
      calls += 1
      if (calls === 1) {
        yield { type: 'finish', reason: 'stop' }
        return
      }
      yield { type: 'text-delta', text: '图中文字' }
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false, recognizeTimeoutMs: 2000 })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'image/png',
      text: '',
      image: { mediaType: 'image/png', data: 'AAAA' },
    }),
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/a.png' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.equal(calls, 2)
  assert.notEqual(outcome[0]?.isError, true, content)
  assert.match(content, /图中文字/)
})

test('识图超时前已流式收到部分文字时保留这部分，不再整段丢弃', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })

  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* (_request, signal) {
      yield { type: 'text-delta', text: '图中榜单：No.1 张三 1000' }
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', () => resolve(), { once: true })
      })
      throw new Error('aborted')
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false, recognizeTimeoutMs: 100 })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'image/png',
      text: '',
      image: { mediaType: 'image/png', data: 'AAAA' },
    }),
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/a.png' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.notEqual(outcome[0]?.isError, true, content)
  assert.match(content, /No\.1 张三 1000/)
})

test('looksLikeModelReasoning 只对推理推导类正文判真，不误伤正常识图结果', () => {
  const leak = '" 没有内容？ 然后用户说上一条回复被截断，请续写。需要从断掉地方接着写。' +
    '然而没有已输出内容。需要输出完整答案？但用户说不要重复已经写出内容，也不要重新开头。' +
    '我们需要从图片中提取精确数据。图片是折线图，两条线 wd 和 L2。'
  assert.equal(looksLikeModelReasoning(leak), true)
  assert.equal(looksLikeModelReasoning(
    'Let me carefully examine the chart. I need to extract each axis tick value and series data.',
  ), true)

  const normal = '1. 来自宇宙的锦鲤 [铁粉1] 简介：锻炼身体，保卫萝卜。上月互动数：756\n' +
    '2. 我爱喝蓝莓汁zzz [铁粉3] 上月互动数：696\n' +
    '图像说明：橙色系卡通插画风格的粉丝互动榜。'
  assert.equal(looksLikeModelReasoning(normal), false)
  assert.equal(looksLikeModelReasoning('纵轴刻度：0.60、0.65、0.70；图例：wd、L2；横轴 1 至 30 逐点取值：1：wd=0.59，L2=0.60'), false)
})

test('识图正文混入模型推理过程时不当作识图结果返回，转成失败回执', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })

  let calls = 0
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* () {
      calls += 1
      yield {
        type: 'text-delta',
        text: '" 没有内容？ 然后用户说上一条回复被截断，请续写。需要从断掉地方接着写。' +
          '我们需要从图片中提取精确数据。图片是折线图，两条线 wd 和 L2。',
      }
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false, recognizeTimeoutMs: 100 })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'image/png',
      text: '',
      image: { mediaType: 'image/png', data: 'AAAA' },
    }),
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/a.png' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.equal(calls, 2, '推理正文不算结果，会用剩余预算再试一次')
  assert.equal(outcome[0]?.isError, true, content)
  assert.doesNotMatch(content, /没有内容？/)
})

test('isImageUrl 按路径扩展名判断图片地址', () => {
  assert.equal(isImageUrl('https://www.fast.ai/images/compare_acc.png'), true)
  assert.equal(isImageUrl('https://example.com/a.JPG?x=1'), true)
  assert.equal(isImageUrl('https://example.com/page.html'), false)
  assert.equal(isImageUrl('not a url'), false)
})

test('douyinProfileUrl 把抖音分享页落点改写成主站用户主页', () => {
  const sec = 'MS4wLjABAAAABQapryGPhkxqcOLpt8Al9fvLvJ2KOyFYsotXOBHwR2I'
  assert.equal(
    douyinProfileUrl(`https://www.iesdouyin.com/share/user/59926124353?sec_uid=${sec}&did=xx&app=aweme`),
    `https://www.douyin.com/user/${sec}`,
  )
  assert.equal(douyinProfileUrl('https://www.douyin.com/user/a'), undefined)
  assert.equal(douyinProfileUrl('https://www.iesdouyin.com/share/user/1'), undefined)
  assert.equal(douyinProfileUrl('not a url'), undefined)
})

test('抖音短链落点是分享空壳时改抓主站公开主页并说明改写', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: false })
  const sec = 'MS4wLjABAAAABQapryGPhkxqcOLpt8Al9fvLvJ2KOyFYsotXOBHwR2I'
  const calls: string[] = []
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => {
      calls.push(request.url)
      if (request.url === 'https://v.douyin.com/eUfHfRV') {
        return {
          url: request.url,
          finalUrl: `https://www.iesdouyin.com/share/user/59926124353?sec_uid=${sec}&app=aweme`,
          status: 200,
          contentType: 'text/html',
          text: '<html><body></body><script>var x=1</script></html>',
        }
      }
      if (request.url === `https://www.douyin.com/user/${sec}`) {
        return {
          url: request.url,
          finalUrl: request.url,
          status: 200,
          contentType: 'text/html',
          text: '<html><head><title>密子君的抖音</title></head><body><article><p>密子君 女 IP属地：四川 四川·成都 抖音号：mizijun0405</p></article></body></html>',
        }
      }
      throw new Error(`unexpected url ${request.url}`)
    },
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://v.douyin.com/eUfHfRV' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.equal(outcome[0]?.isError, undefined, content)
  assert.deepEqual(calls, ['https://v.douyin.com/eUfHfRV', `https://www.douyin.com/user/${sec}`])
  assert.match(content, /分享页/)
  assert.match(content, new RegExp(`https://www\\.douyin\\.com/user/${sec}`))
  assert.match(content, /四川·成都/)
})

test('抖音分享页改抓主站主页前遵守 robots 判定', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: true })
  ctx.robots.check = async (url: string) => ({
    allowed: !url.startsWith('https://www.douyin.com/'),
    reason: 'disallowed',
    pattern: '/user',
    robotsUrl: 'https://www.douyin.com/robots.txt',
  })
  const sec = 'MS4wLjABAAAABQapryGPhkxqcOLpt8Al9fvLvJ2KOyFYsotXOBHwR2I'
  const calls: string[] = []
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => {
      calls.push(request.url)
      if (request.url === 'https://v.douyin.com/eUfHfRV') {
        return {
          url: request.url,
          finalUrl: `https://www.iesdouyin.com/share/user/59926124353?sec_uid=${sec}`,
          status: 200,
          contentType: 'text/html',
          text: '<html><body></body></html>',
        }
      }
      return {
        url: request.url,
        status: 200,
        contentType: 'text/html',
        text: '<html><body><article><p>不该抓到的主页</p></article></body></html>',
      }
    },
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://v.douyin.com/eUfHfRV' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.ok(!calls.includes(`https://www.douyin.com/user/${sec}`), 'robots 拒绝时不应请求主站主页')
  assert.ok(!content.includes('不该抓到的主页'), content)
})

test('图片地址不走文本化后端，即使显式指定 firecrawl 也直连取原图', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* () {
      yield { type: 'text-delta', text: '图中文字' }
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false })

  const used: string[] = []
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => {
      used.push('stub')
      return {
        url: request.url,
        status: 200,
        contentType: 'image/png',
        text: '',
        image: { mediaType: 'image/png', data: 'AAAA' },
      }
    },
  })
  ctx.web.registerFetchProvider({
    id: 'firecrawl',
    available: () => true,
    fetch: async (request) => {
      used.push('firecrawl')
      return {
        url: request.url,
        status: 200,
        contentType: 'text/markdown',
        text: '| Category | wd |\n| --- | --- |\n| 5 | 0.825 |',
      }
    },
  })

  const outcome = await ctx.tools.execute(
    [{
      id: 'c1',
      name: 'web_fetch',
      arguments: { url: 'https://www.fast.ai/images/compare_acc.png', provider: 'firecrawl' },
    }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.deepEqual(used, ['stub'], '图片地址应直连取字节，不经过 firecrawl 文本化')
  assert.match(content, /图中文字/)
  assert.ok(!content.includes('0.825'), content)
})

test('识图提示要求图表逐点列出横轴刻度与各系列取值', async () => {  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })
  const prompts: string[] = []
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* (request) {
      const first = (request as { messages: Array<{ content: Array<{ text?: string }> }> }).messages[0]!
      prompts.push(first.content.map((part) => part.text ?? '').join(''))
      yield { type: 'text-delta', text: 'x=1: wd=0.65, L2=0.66' }
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'image/png',
      text: '',
      image: { mediaType: 'image/png', data: 'AAAA' },
    }),
  })

  await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/chart.png' } }],
    {},
  )
  assert.equal(prompts.length, 1)
  assert.match(prompts[0]!, /横轴刻度/)
  assert.match(prompts[0]!, /逐行给出/)
})

test('识图失败后换 provider 重抓同一图片地址也不重新识图', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })

  let calls = 0
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* () {
      calls += 1
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false, recognizeTimeoutMs: 100 })

  const imageProvider = (id: string): WebFetchProvider => ({
    id,
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      contentType: 'image/png',
      text: '',
      image: { mediaType: 'image/png', data: 'AAAA' },
    }),
  })
  ctx.web.registerFetchProvider(imageProvider('stub'))
  ctx.web.registerFetchProvider(imageProvider('firecrawl'))

  const call = (args: Record<string, unknown>) =>
    ctx.tools.execute([{ id: 'c1', name: 'web_fetch', arguments: args }], {})

  const first = await call({ url: 'https://example.com/a.png' })
  assert.equal(first[0]?.isError, true)
  assert.equal(calls, 2)

  const second = await call({ url: 'https://example.com/a.png', provider: 'firecrawl' })
  const content = String(second[0]?.content ?? '')
  assert.match(content, /该图片本轮已识图失败过/)
  assert.match(content, /换 provider 也不会重新识图/)
  assert.equal(calls, 2, '换 provider 不应再次调用识图模型')
})

test('任务预算剩余不足时不再发起抓取', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: false })
  ctx.provide('taskBudget', { remaining: () => 10_000 })

  let fetched = 0
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => {
      fetched += 1
      return { url: request.url, status: 200, contentType: 'text/markdown', text: '# 正文' }
    },
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.match(content, /剩余时间不足以完成抓取/)
  assert.match(content, /立即用已经拿到的信息作答/)
  assert.equal(fetched, 0, '预算不足时不该发起网络请求')
})

test('任务预算剩余不足时图片抓取完也不再识图', async () => {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'stub' })
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  await ctx.plugin(LlmRuntime, { defaultProvider: 'fake' })
  let calls = 0
  ctx.llm.registerAdapter({
    provider: 'fake',
    stream: async function* () {
      calls += 1
      yield { type: 'text-delta', text: '不应执行' }
      yield { type: 'finish', reason: 'stop' }
    },
  })
  applyWebTool(ctx, { fetch: true, respectRobots: false, recognizeTimeoutMs: 30_000 })
  ctx.provide('taskBudget', { remaining: () => 25_000 })
  ctx.web.registerFetchProvider({
    id: 'stub',
    available: () => true,
    fetch: async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 30))
      return {
        url: request.url,
        status: 200,
        contentType: 'image/png',
        text: '',
        image: { mediaType: 'image/png', data: 'AAAA' },
      }
    },
  })

  const outcome = await ctx.tools.execute(
    [{ id: 'c1', name: 'web_fetch', arguments: { url: 'https://example.com/a.png' } }],
    {},
  )
  const content = String(outcome[0]?.content ?? '')
  assert.match(content, /剩余时间不足以完成识图/)
  assert.equal(calls, 0, '预算不足时不该再调用识图模型')
})
