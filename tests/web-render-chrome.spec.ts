import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildArgs } from '../packages/web/web-render-chrome/src/index.ts'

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
