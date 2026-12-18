import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRobots, parseSitemaps, pickGroup, matchPath } from '../packages/web/robots/src/index.ts'

const ZHIPIN = `User-agent: *
Disallow: /*?query=*
Disallow: *?city=*
Disallow: /*?*
Disallow: /job_detail/l*.html`

test('最长 UA 匹配优先于通配', () => {
  const text = `User-agent: *
Disallow: /
User-agent: coridis-bot
Disallow: /private`
  const groups = parseRobots(text)
  assert.equal(pickGroup(groups, 'coridis-bot/0.1'), groups[1])
  assert.equal(pickGroup(groups, 'other-bot'), groups[0])
})

test('带查询串的搜索页被拒绝（BOSS 反例）', () => {
  const group = pickGroup(parseRobots(ZHIPIN), 'coridis-bot/0.1')
  const bad = matchPath(group, '/web/geek/job?query=大数据&city=101010100')
  assert.equal(bad.allowed, false)
  const good = matchPath(group, '/about')
  assert.equal(good.allowed, true)
})

test('Allow 与 Disallow 同长时 Allow 优先', () => {
  const text = `User-agent: *
Disallow: /a
Allow: /a`
  const group = pickGroup(parseRobots(text), 'x')
  assert.equal(matchPath(group, '/a/b').allowed, true)
})

test('更长的规则获胜', () => {
  const text = `User-agent: *
Disallow: /a
Allow: /a/b`
  const group = pickGroup(parseRobots(text), 'x')
  assert.equal(matchPath(group, '/a/c').allowed, false)
  assert.equal(matchPath(group, '/a/b/c').allowed, true)
})

test('结尾 $ 锚定', () => {
  const text = `User-agent: *
Disallow: /*.jpg$`
  const group = pickGroup(parseRobots(text), 'x')
  assert.equal(matchPath(group, '/pic/a.jpg').allowed, false)
  assert.equal(matchPath(group, '/pic/a.jpg.html').allowed, true)
})

test('空 Disallow 表示全站允许', () => {
  const text = `User-agent: *
Disallow:`
  const group = pickGroup(parseRobots(text), 'x')
  assert.equal(matchPath(group, '/anything').allowed, true)
})

test('注释与空行被忽略', () => {
  const text = `# 注释
User-agent: *   # 行尾注释

Disallow: /x`
  const groups = parseRobots(text)
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0]?.rules, [{ allow: false, pattern: '/x' }])
})

test('robots 拉取失败只缓存一小会儿，抖动恢复后能重新判定', async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const RobotsPlugin = (await import('../packages/web/robots/src/index.ts')).default
  const ctx = new Context()
  await ctx.plugin(RobotsPlugin, {})

  const original = globalThis.fetch
  let fail = true
  globalThis.fetch = (async () => {
    if (fail) throw new Error('network jitter')
    return new Response('User-agent: *\nDisallow: /private', { status: 200 })
  }) as typeof fetch

  try {
    const first = await ctx.robots.check('https://example.com/private')
    assert.equal(first.reason, 'robots-unavailable')

    // 抖动恢复，但仍在失败缓存期内：仍按缓存判为不可达
    fail = false
    const realNow = Date.now
    Date.now = () => realNow() + 5_000
    const during = await ctx.robots.check('https://example.com/private')
    Date.now = realNow
    assert.equal(during.reason, 'robots-unavailable')
    assert.equal(during.cached, true)

    // 超过失败缓存期后重新拉取，拿到真实规则
    Date.now = () => realNow() + 60_000
    const after = await ctx.robots.check('https://example.com/private')
    Date.now = realNow
    assert.equal(after.reason, 'disallowed')
    assert.equal(after.cached, false)
  } finally {
    globalThis.fetch = original
  }
})

test('本机读不到 robots.txt 时改由远端后端代读，规则仍按同一套判定', async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const RobotsPlugin = (await import('../packages/web/robots/src/index.ts')).default
  const WebPlugin = (await import('../packages/web/web/src/index.ts')).default
  const ctx = new Context()
  await ctx.plugin(WebPlugin, { fetchProvider: 'firecrawl' })
  await ctx.plugin(RobotsPlugin, {})
  ctx.web.registerFetchProvider({
    id: 'firecrawl',
    available: () => true,
    fetch: async (request) => ({
      url: request.url,
      status: 200,
      text: 'User-agent: *\nDisallow: /private\nAllow: /videos',
    }),
  })

  const original = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('network jitter')
  }) as typeof fetch
  try {
    const blocked = await ctx.robots.check('https://www.youtube.com/private')
    assert.equal(blocked.reason, 'disallowed')
    assert.equal(blocked.allowed, false)
    const allowed = await ctx.robots.check('https://www.youtube.com/videos')
    assert.equal(allowed.reason, 'allowed')
    assert.equal(allowed.cached, true)
  } finally {
    globalThis.fetch = original
  }
})

test('本机读不到 robots.txt 且远端也没有可选后端时仍判为不可用', async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const RobotsPlugin = (await import('../packages/web/robots/src/index.ts')).default
  const ctx = new Context()
  await ctx.plugin(RobotsPlugin, {})

  const original = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('network jitter')
  }) as typeof fetch
  try {
    const verdict = await ctx.robots.check('https://www.youtube.com/videos')
    assert.equal(verdict.reason, 'robots-unavailable')
    assert.equal(verdict.allowed, false)
  } finally {
    globalThis.fetch = original
  }
})

test('提取 robots.txt 里声明的 Sitemap 地址，与分组无关', () => {
  const text = `User-agent: *
Disallow: /private
Sitemap: https://example.com/sitemap.xml
Sitemap: https://example.com/news-sitemap.xml # 新闻
# Sitemap: https://example.com/commented.xml
`
  assert.deepEqual(parseSitemaps(text), [
    'https://example.com/sitemap.xml',
    'https://example.com/news-sitemap.xml',
  ])
  assert.deepEqual(parseSitemaps('User-agent: *\nDisallow:'), [])
})
