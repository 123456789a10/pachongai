import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compose } from '../apps/cli/src/index.ts'

test('search.yml 集中配置三个后端与 web_search', async () => {
  const rows = await compose('base', [])
  const byId = new Map(rows.map((row) => [row.id, row]))

  assert.equal(byId.get('web-search')?.config?.['apiKeyEnv'], 'DEEPSEEK_API_KEY')
  assert.equal(byId.get('web-search')?.config?.['baseUrlEnv'], 'DEEPSEEK_BASE_URL')
  assert.equal(byId.get('web-search-serper')?.config?.['apiKeyEnv'], 'SERPER_API_KEY')
  assert.equal(byId.get('web-search-tavily')?.config?.['apiKeyEnv'], 'TAVILY_API_KEY')
  assert.equal(byId.get('web-search-tavily')?.config?.['searchDepth'], 'basic')

  const tool = byId.get('tool-web-search')
  assert.equal(tool?.config?.['quality'], true)
  assert.equal(tool?.config?.['qualityThreshold'], 0.7)
  assert.equal(tool?.config?.['backends'], undefined, '默认按 search.yml 行序决定优先级')
})

test('后端在装配中的先后顺序与 search.yml 一致', async () => {
  const ids = (await compose('base', [])).map((row) => row.id)
  const positions = ['web-search', 'web-search-serper', 'web-search-tavily'].map((id) => ids.indexOf(id))

  assert.ok(positions.every((position) => position >= 0))
  assert.deepEqual(positions, [...positions].sort((left, right) => left - right))
})
