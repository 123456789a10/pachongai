import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { WebSearchSource } from '@coridis/web'
import { BackendRanker, resultQuality } from '../packages/web/tool-web-search/src/ranking.ts'

function source(host: string, index: number, extra: Partial<WebSearchSource> = {}): WebSearchSource {
  return { url: `https://${host}.test/${index}`, title: `${host}-${index}`, ...extra }
}

test('空结果质量分为 0，三项齐全为 1', () => {
  assert.equal(resultQuality([]), 0)
  assert.equal(
    resultQuality([
      source('a', 1, { snippet: '摘要' }),
      source('b', 2, { snippet: '摘要' }),
      source('c', 3, { snippet: '摘要' }),
    ]),
    1,
  )
})

test('同主机、缺摘要都会压低质量分', () => {
  const sameHost = resultQuality([source('a', 1), source('a', 2), source('a', 3)])
  assert.ok(Math.abs(sameHost - (0.6 + 0.125 + 0.05)) < 1e-9)

  const duplicated = resultQuality([
    source('a', 1, { snippet: '摘要' }),
    source('a', 2, { snippet: '摘要' }),
    source('b', 3, { snippet: '摘要' }),
  ])
  assert.ok(duplicated < 1)
})

test('冷启动保持配置顺序，记录后按质量分调整', () => {
  const ranker = new BackendRanker()
  const backends = [{ id: 'a' }, { id: 'b' }]

  assert.deepEqual(ranker.order(backends).map((backend) => backend.id), ['a', 'b'])

  ranker.record({ backend: 'a', ok: true, quality: 0, ms: 10 })
  ranker.record({ backend: 'b', ok: true, quality: 1, ms: 10 })
  assert.deepEqual(ranker.order(backends).map((backend) => backend.id), ['b', 'a'])
})

test('多次成功按指数移动平均平滑', () => {
  const ranker = new BackendRanker({ alpha: 0.5 })

  ranker.record({ backend: 'a', ok: true, quality: 0, ms: 10 })
  ranker.record({ backend: 'a', ok: true, quality: 1, ms: 10 })
  assert.equal(ranker.snapshot()['a']?.quality, 0.5)

  ranker.record({ backend: 'a', ok: true, quality: 1, ms: 10 })
  assert.equal(ranker.snapshot()['a']?.quality, 0.75)
})

test('失败按成功率拉低排序分，长期失败的后端下沉', () => {
  const ranker = new BackendRanker()

  ranker.record({ backend: 'a', ok: true, quality: 1, ms: 10 })
  ranker.record({ backend: 'a', ok: false, quality: 0, ms: 10 })
  assert.equal(ranker.score('a'), 0.5)

  ranker.record({ backend: 'b', ok: true, quality: 0.8, ms: 10 })
  assert.deepEqual(
    ranker.order([{ id: 'a' }, { id: 'b' }]).map((backend) => backend.id),
    ['b', 'a'],
  )
})

test('按探索周期把最久未用的后端提到首位', () => {
  const ranker = new BackendRanker({ exploreEvery: 2 })
  const backends = [{ id: 'a' }, { id: 'b' }]

  ranker.record({ backend: 'a', ok: true, quality: 1, ms: 10, at: 200 })
  ranker.record({ backend: 'b', ok: true, quality: 0.9, ms: 10, at: 100 })

  assert.deepEqual(ranker.order(backends).map((backend) => backend.id), ['a', 'b'])
  assert.deepEqual(ranker.order(backends).map((backend) => backend.id), ['b', 'a'])
})

test('快照可以恢复排序分与最后一次尝试时间', () => {
  const original = new BackendRanker({ exploreEvery: 2 })
  original.record({ backend: 'a', ok: true, quality: 1, ms: 20, at: 100 })
  original.record({ backend: 'b', ok: false, quality: 0, ms: 20, at: 200 })

  const restored = new BackendRanker({ exploreEvery: 2 })
  restored.restore(original.snapshot())
  assert.equal(restored.score('a'), 1)
  assert.equal(restored.score('b'), 0)
  assert.deepEqual(
    restored.order([{ id: 'b' }, { id: 'a' }]).map((backend) => backend.id),
    ['a', 'b'],
  )
})

test('暖机期暴露未采样后端，采样后清空', () => {
  const ranker = new BackendRanker()
  const backends = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]

  assert.deepEqual(ranker.unsampled(backends, 'zh').map((item) => item.id), ['a', 'b', 'c'])

  ranker.record({ backend: 'a', ok: true, quality: 1, ms: 10, kind: 'zh' })
  assert.deepEqual(ranker.unsampled(backends, 'zh').map((item) => item.id), ['b', 'c'])
  // 中英文分开：英文仍全部未采样
  assert.deepEqual(ranker.unsampled(backends, 'en').map((item) => item.id), ['a', 'b', 'c'])

  ranker.record({ backend: 'b', ok: true, quality: 1, ms: 10, kind: 'zh' })
  ranker.record({ backend: 'c', ok: true, quality: 1, ms: 10, kind: 'zh' })
  assert.deepEqual(ranker.unsampled(backends, 'zh'), [])
})

test('中英文经验分开积累，各自选出表现更好的后端', () => {
  const ranker = new BackendRanker()
  const backends = [{ id: 'a' }, { id: 'b' }]

  ranker.record({ backend: 'a', ok: true, quality: 0.9, ms: 10, kind: 'zh' })
  ranker.record({ backend: 'b', ok: true, quality: 0.2, ms: 10, kind: 'zh' })
  ranker.record({ backend: 'a', ok: true, quality: 0.2, ms: 10, kind: 'en' })
  ranker.record({ backend: 'b', ok: true, quality: 0.9, ms: 10, kind: 'en' })

  const ids = (kind: 'zh' | 'en') => ranker.order(backends, kind).map((backend) => backend.id)
  assert.deepEqual(ids('zh'), ['a', 'b'])
  assert.deepEqual(ids('en'), ['b', 'a'])
})

test('缺少该语言的样本时回退到整体统计', () => {
  const ranker = new BackendRanker()
  ranker.record({ backend: 'a', ok: true, quality: 0, ms: 10, kind: 'zh' })
  ranker.record({ backend: 'b', ok: true, quality: 1, ms: 10, kind: 'zh' })

  assert.deepEqual(
    ranker.order([{ id: 'a' }, { id: 'b' }], 'en').map((backend) => backend.id),
    ['b', 'a'],
  )
})

test('按语言拆分的快照可以恢复', () => {
  const original = new BackendRanker()
  original.record({ backend: 'a', ok: true, quality: 0.9, ms: 10, kind: 'zh' })
  original.record({ backend: 'b', ok: true, quality: 0.1, ms: 10, kind: 'zh' })
  original.record({ backend: 'a', ok: true, quality: 0.1, ms: 10, kind: 'en' })
  original.record({ backend: 'b', ok: true, quality: 0.9, ms: 10, kind: 'en' })

  const restored = new BackendRanker()
  restored.restore(original.snapshot())
  restored.restoreByKind(original.snapshotByKind())

  const ids = (kind: 'zh' | 'en') => restored.order([{ id: 'a' }, { id: 'b' }], kind).map((backend) => backend.id)
  assert.deepEqual(ids('zh'), ['a', 'b'])
  assert.deepEqual(ids('en'), ['b', 'a'])
})

test('按语言快照里的非法条目被跳过', () => {
  const ranker = new BackendRanker()
  ranker.restoreByKind({
    a: { zh: { quality: 1, calls: 1, failures: 2 }, en: { quality: 0.4, calls: 2, failures: 0 } },
    b: { zh: { quality: 'x', calls: 1, failures: 0 } },
  })

  assert.equal(ranker.score('a', 'zh'), 0.5, '失败数超过调用数的条目应被丢弃')
  assert.equal(ranker.score('a', 'en'), 0.4)
  assert.equal(ranker.score('b', 'zh'), 0.5)
})
