import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRequirement, buildPlan, toCount } from '@coridis/crawl-planner'

const CONFIG = { hardMaxRecords: 50_000, hardMaxPages: 200, defaultTimeBudgetMs: 30 * 60_000 }

test('中文数字与阿拉伯数字都能识别', () => {
  assert.equal(toCount('35'), 35)
  assert.equal(toCount('三'), 3)
  assert.equal(toCount('十'), 10)
  assert.equal(toCount('十二'), 12)
  assert.equal(toCount('二十'), 20)
  assert.equal(toCount('三十五'), 35)
  assert.equal(toCount('一百'), 100)
  assert.equal(toCount('一百二十'), 120)
  assert.equal(toCount('两百'), 200)
  // 千、万超出翻页与导出的实际范围，当成没写
  assert.equal(toCount('一千'), undefined)
})

test('典型需求：字段、格式、年限、条数都能拆出来', () => {
  const draft = parseRequirement(
    '帮我收集近三年国内主要城市空气质量数据，按城市和日期整理成CSV，最多500条',
  )
  assert.equal(draft.goal, '收集近三年国内主要城市空气质量数据')
  assert.deepEqual(draft.fields, ['城市', '日期'])
  assert.deepEqual(draft.formats, ['csv'])
  assert.deepEqual(draft.timeRange, { years: 3 })
  assert.equal(draft.limits.maxRecords, 500)
  // 需求里没给网址，必须要求澄清
  assert.ok(draft.missing.includes('target-hosts'))
})

test('字段抽取不会把数字上限当成字段', () => {
  const draft = parseRequirement(
    '找近期的公开政策文件，提取标题、发布机构、日期和要点，30页以内，2小时',
  )
  assert.deepEqual(draft.fields, ['标题', '发布机构', '日期', '要点'])
  assert.equal(draft.limits.maxPages, 30)
  assert.equal(draft.limits.timeBudgetMs, 2 * 3_600_000)
  // 没提格式，应显式列为缺项
  assert.ok(draft.missing.includes('output-format'))
})

test('「按 A 分档的汇总表」是产出形式，字段取读取清单', () => {
  const draft = parseRequirement(
    '近三年广州市在售新能源车型：从车系列表页翻到第 3 页，逐个读取详情页的价格区间、车型名称、上市时间与经销商数量，' +
      '遇到 robots 不允许的站点改抓同站分类页，按车型去重后导出 CSV，并附一份按价格区间分档的汇总表。',
  )
  assert.deepEqual(draft.fields, ['价格区间', '车型名称', '上市时间', '经销商数量'])
  assert.ok(!draft.fields.some((field) => field.includes('分档')))
})

test('「按 A 汇总」的单字段写法仍然生效', () => {
  const draft = parseRequirement('抓 https://www.chinanews.com.cn/ 的新闻标题，按栏目汇总成表格')
  assert.deepEqual(draft.fields, ['栏目'])
})

test('需求里写了网址就作为候选域名', () => {
  const draft = parseRequirement('抓 https://www.chinanews.com.cn/scroll-news/news1.html 的标题，输出json')
  assert.deepEqual(draft.candidateHosts, ['www.chinanews.com.cn'])
  assert.ok(!draft.missing.includes('target-hosts'))
  assert.deepEqual(draft.formats, ['json'])
})

test('信息太少时列出所有缺项而不是瞎猜', () => {
  const draft = parseRequirement('帮我搞点数据')
  assert.ok(draft.missing.includes('fields'))
  assert.ok(draft.missing.includes('output-format'))
  assert.ok(draft.missing.includes('limits'))
  assert.ok(draft.missing.includes('target-hosts'))
})

test('缺项未补齐时拒绝出计划', () => {
  const draft = parseRequirement('帮我收集数据，输出csv')
  const result = buildPlan(
    { draft, startUrl: 'https://a.test/list', itemSelector: 'li', fields: { 标题: 'a' } },
    CONFIG,
  )
  assert.equal(result.ok, false)
  assert.ok(result.issues.some((issue) => issue.includes('未确认项')))
})

test('白名单缺失时拒绝，且给出明确原因', () => {
  const draft = parseRequirement('抓 https://a.test/list 的标题，输出csv，最多100条')
  const result = buildPlan(
    { draft, startUrl: 'https://a.test/list', itemSelector: 'li', fields: { 标题: 'a' }, allowedHosts: [] },
    CONFIG,
  )
  assert.equal(result.ok, false)
  assert.ok(result.issues.some((issue) => issue.includes('白名单')))
})

test('起始域名不在白名单内时拒绝', () => {
  const draft = parseRequirement('抓 https://a.test/list 的标题，输出csv，最多100条')
  const result = buildPlan(
    {
      draft,
      startUrl: 'https://evil.test/list',
      itemSelector: 'li',
      fields: { 标题: 'a' },
      allowedHosts: ['a.test'],
    },
    CONFIG,
  )
  assert.equal(result.ok, false)
  assert.ok(result.issues.some((issue) => issue.includes('不在白名单')))
})

test('信息齐全时产出计划，并把上限夹在硬上限内', () => {
  const draft = parseRequirement('抓 https://a.test/list 的标题和日期，输出csv，最多500条')
  const result = buildPlan(
    {
      draft,
      startUrl: 'https://a.test/list?page={page}',
      itemSelector: 'li',
      fields: { 标题: 'a', 日期: '.t' },
      page: { mode: 'url' },
      limits: { maxPages: 9999 },
    },
    { hardMaxRecords: 1_000, hardMaxPages: 20, defaultTimeBudgetMs: 60_000 },
  )

  assert.equal(result.ok, true, result.issues.join(' / '))
  const plan = result.plan
  assert.ok(plan)
  assert.equal(plan.limits.maxPages, 20, '页数应被硬上限夹住')
  assert.equal(plan.limits.maxRows, 500, '条数取草案')
  assert.equal(plan.limits.timeBudgetMs, 60_000, '时间预算取默认')
  assert.deepEqual(plan.allowedHosts, ['a.test'])
  assert.equal(plan.confirmed, false, '计划必须待确认')
})
