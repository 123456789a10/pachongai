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

test('排序器冷启动保持配置顺序，记录后按平均分调整', () => {
  const ranker = new BackendRanker()
  const backends = [{ id: 'a' }, { id: 'b' }]

  assert.deepEqual(ranker.order(backends).map((backend) => backend.id), ['a', 'b'])

  ranker.record('a', 0)
  ranker.record('b', 1)
  assert.deepEqual(ranker.order(backends).map((backend) => backend.id), ['b', 'a'])
})

test('多次记录按指数移动平均平滑', () => {
  const ranker = new BackendRanker(0.5)

  ranker.record('a', 0)
  ranker.record('a', 1)
  assert.equal(ranker.score('a'), 0.5)

  ranker.record('a', 1)
  assert.equal(ranker.score('a'), 0.75)
  assert.equal(ranker.score('unseen'), 0)
})
