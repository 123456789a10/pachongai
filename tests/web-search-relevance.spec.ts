import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { WebSearchSource } from '@coridis/web'
import { queryKind, relevanceOf, termsOf } from '../packages/web/tool-web-search/src/relevance.ts'

function source(title: string, snippet?: string): WebSearchSource {
  return {
    url: `https://example.test/${encodeURIComponent(title)}`,
    title,
    ...(snippet === undefined ? {} : { snippet }),
  }
}

test('汉字占一半以上判为中文查询', () => {
  assert.equal(queryKind('中新网 新闻'), 'zh')
  assert.equal(queryKind('中文ab'), 'zh')
  assert.equal(queryKind('DeepSeek V4 发布'), 'en')
  assert.equal(queryKind(''), 'zh')
})

test('中文取二元组，英文取长度不少于 2 的词', () => {
  assert.deepEqual(termsOf('DeepSeek V4'), ['deepseek', 'v4'])
  assert.deepEqual(termsOf('中新网'), ['中新', '新网'])
  assert.deepEqual(termsOf('AI'), ['ai'])
})

test('提到一半以上查询词的结果才算命中', () => {
  const sources = [
    source('中新网新闻中心', '中国新闻网官方站点'),
    source('今日天气', '晴'),
  ]
  // 查询词为 中新 / 新网，第一条全中，第二条一个不中
  assert.equal(relevanceOf(sources, '中新网'), 0.5)
})

test('命中率只看前 5 条', () => {
  const sources = [
    ...Array.from({ length: 5 }, (_, index) => source(`无关 ${index}`)),
    source('中新网新闻'),
  ]
  assert.equal(relevanceOf(sources, '中新网'), 0)
})

test('空结果或无可比对词时为 0', () => {
  assert.equal(relevanceOf([], '中新网'), 0)
  assert.equal(relevanceOf([source('中新网')], '?'), 0)
})
