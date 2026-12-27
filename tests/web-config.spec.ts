import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compose } from '../apps/cli/src/index.ts'

test('web.yml 集中配置接缝、搜索与抓取后端', async () => {
  const rows = await compose('base', [])
  const byId = new Map(rows.map((row) => [row.id, row]))

  assert.equal(byId.get('web')?.config?.['searchProvider'], 'deepseek-search-api')
  assert.equal(byId.get('web')?.config?.['fetchProvider'], 'http')
  assert.equal(byId.get('web')?.config?.['fetchCacheSize'], 64)

  assert.equal(byId.get('web-search')?.config?.['apiKeyEnv'], 'DEEPSEEK_API_KEY')
  assert.equal(byId.get('web-search-serper')?.config?.['apiKeyEnv'], 'SERPER_API_KEY')
  assert.equal(byId.get('web-search-tavily')?.config?.['searchDepth'], 'basic')

  assert.equal(byId.get('web-fetch-http')?.config?.['userAgent'], 'Mozilla/5.0 (compatible; coridis-bot/0.1)')
  assert.equal(byId.get('web-fetch-http')?.config?.['siteCookiesEnv'], 'CORIDIS_SITE_COOKIES')
  assert.equal(byId.get('web-fetch-deepseek')?.config?.['apiKeyEnv'], 'DEEPSEEK_API_KEY')
  assert.equal(byId.get('web-fetch-firecrawl')?.config?.['maxCalls'], 100)
  assert.equal(byId.get('web-render-chrome')?.config?.['userAgent'], 'Mozilla/5.0 (compatible; coridis-bot/0.1)')
  assert.equal(byId.get('web-render-chrome')?.config?.['siteCookiesEnv'], 'CORIDIS_SITE_COOKIES')

  const search = byId.get('tool-web-search')
  assert.equal(search?.config?.['quality'], true)
  assert.equal(search?.config?.['memoryPath'], '.dsh/memory/search-backends.json')
  assert.equal(search?.config?.['persist'], true)
  assert.equal(search?.config?.['backends'], undefined, '默认按 web.yml 行序决定冷启动优先级')

  assert.equal(byId.get('tool-web')?.config?.['respectRobots'], true)
  assert.equal(byId.get('tool-web')?.config?.['memoryPath'], '.dsh/memory/fetch-hosts.json')
  assert.equal(byId.get('tool-web')?.config?.['persist'], true)
  assert.equal(byId.get('tool-sitemap')?.config?.['respectRobots'], true)
  assert.equal(byId.get('tool-sitemap')?.config?.['maxUrls'], 200)
})

test('后端在装配中的先后顺序与 web.yml 一致', async () => {
  const ids = (await compose('base', [])).map((row) => row.id)
  const positions = ['web-search', 'web-search-serper', 'web-search-tavily'].map((id) => ids.indexOf(id))

  assert.ok(positions.every((position) => position >= 0))
  assert.deepEqual(positions, [...positions].sort((left, right) => left - right))
})
