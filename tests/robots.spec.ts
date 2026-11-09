import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRobots, pickGroup, matchPath } from '../packages/web/robots/src/index.ts'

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
