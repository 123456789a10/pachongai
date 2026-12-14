import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { WebSearchSource } from '@coridis/web'
import { searchWithPriority } from '../packages/web/tool-web-search/src/parallel.ts'
import type { SearchBackend } from '../packages/web/tool-web-search/src/types.ts'

function source(host: string): WebSearchSource {
  return { url: `https://${host}.test/1`, title: `${host} 标题`, snippet: '摘要内容' }
}

function okBackend(id: string): SearchBackend {
  return { id, search: async () => ({ sources: [source(id)], truncated: false }) }
}

/** 等两秒再交结果，用来触发工具自身的超时。 */
function slowBackend(id: string): SearchBackend {
  return {
    id,
    search: (_query, _limit, signal) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve({ sources: [source(id)], truncated: false }), 2000)
        signal.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(signal.reason ?? new Error('检索已取消'))
        })
      }),
  }
}

test('工具自身超时只丢掉超时的那个后端，已拿到的摘要照常交回', async () => {
  const deadline = AbortSignal.timeout(80)
  const result = await searchWithPriority(
    ['甲'],
    [okBackend('fast'), slowBackend('slow')],
    { limit: 5, cancel: new AbortController().signal },
    deadline,
  )

  assert.deepEqual(result.sources.map((item) => item.title), ['fast 标题'])
  assert.ok(result.failures.some((failure) => failure.backend === 'slow'))
})

test('调用方取消时整批作废，不把半截结果当成检索结果', async () => {
  const cancel = new AbortController()
  const pending = searchWithPriority(
    ['甲'],
    [okBackend('fast'), slowBackend('slow')],
    { limit: 5, cancel: cancel.signal },
    AbortSignal.any([cancel.signal, AbortSignal.timeout(5_000)]),
  )
  cancel.abort(new Error('整轮预算耗尽'))

  await assert.rejects(pending, /整轮预算耗尽/)
})
