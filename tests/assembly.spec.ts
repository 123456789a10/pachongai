import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseRows } from '../apps/cli/src/index.ts'

/**
 * 冒烟测试：装配文件里每一行都必须能作为插件加载。
 *
 * 这条用例来自一次真实事故：把契约包（只有抽象类）写进了装配清单，
 * `--dump-config` 一切正常，但真正 `pnpm dev "你好"` 时在加载阶段就崩了。
 * 只看配置不看加载，是查不出这类问题的。
 *
 * `web.yml` 与 `cordis.yml` 使用同一套行语法，Web 相关插件集中在那里配置。
 */
test('cordis.yml 与 web.yml 中每一行都能被 cordis 当作插件加载', async () => {
  const rows = [
    ...parseRows(readFileSync(resolve('cordis.yml'), 'utf8')),
    ...parseRows(readFileSync(resolve('web.yml'), 'utf8')),
  ]
  assert.ok(rows.length >= 20, `只解析出 ${rows.length} 行，装配文件可能没读到`)
  assert.ok(rows.some((row) => row.id === 'web-search-serper'), 'web.yml 应包含 Serper 后端')
  assert.ok(rows.some((row) => row.id === 'web-fetch-deepseek'), 'web.yml 应包含抓取后端')
  assert.ok(rows.some((row) => row.id === 'web-fetch-firecrawl'), 'web.yml 应包含 Firecrawl 后端')
  assert.ok(rows.some((row) => row.id === 'tool-web-search'), 'web.yml 应包含 web_search 配置')

  // 用 apps/cli 的解析上下文，否则 root 依赖里看不到 cli 自己的依赖
  const fromCli = createRequire(resolve('apps/cli/package.json'))
  const broken = []

  for (const row of rows) {
    try {
      const entry = fromCli.resolve(row.name)
      const mod = await import(pathToFileURL(entry).href)
      const valid = typeof mod.default === 'function' || typeof mod.apply === 'function'
      if (!valid) broken.push(`${row.id} (${row.name})`)
    } catch (error) {
      broken.push(`${row.id} (${row.name}) 无法加载：${(error as Error).message.slice(0, 60)}`)
    }
  }

  assert.deepEqual(broken, [], `以下装配行不是合法插件：\n${broken.join('\n')}`)
})
