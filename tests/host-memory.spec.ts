import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import ToolsPlugin from '@coridis/tools'
import FsLocal from '@coridis/fs-local'
import WebPlugin from '../packages/web/web/src/index.ts'
import RobotsPlugin from '../packages/web/robots/src/index.ts'
import CheerioParser from '../packages/html/html-cheerio/src/index.ts'
import { HostMemory } from '../packages/web/tool-web/src/host-memory.ts'
import { apply as applyWebTool } from '../packages/web/tool-web/src/index.ts'

const TTL = 12 * 60 * 60 * 1000

async function memory(initial: string | undefined, onWrite?: (text: string) => void): Promise<HostMemory> {
  let stored = initial
  return HostMemory.open(
    async () => stored,
    async (text) => {
      stored = text
      onWrite?.(text)
    },
  )
}

test('直连失败主机写入文件，并在新实例中恢复', async () => {
  let saved = ''
  const first = await memory(undefined, (text) => {
    saved = text
  })
  const now = Date.now()
  await first.record('en.wikipedia.org', now)
  assert.ok(saved)
  assert.match(saved, /"version": 1/)
  assert.match(saved, /en\.wikipedia\.org/)
  assert.ok(!saved.includes('http'), '不应保存 URL')

  const second = await memory(saved)
  assert.equal(second.has('en.wikipedia.org', now + 1000), true)
  assert.equal(second.has('example.com', now + 1000), false)
})

test('超过有效期后重新视为未知，过期记录不再写回', async () => {
  let saved = ''
  const now = Date.now()
  const first = await memory(undefined, (text) => {
    saved = text
  })
  await first.record('en.wikipedia.org', now)

  const second = await memory(saved)
  assert.equal(second.has('en.wikipedia.org', now + TTL - 1), true)
  assert.equal(second.has('en.wikipedia.org', now + TTL), false)

  const loaded = await memory(JSON.stringify({ version: 1, hosts: { 'old.example': { failedAt: now - TTL } } }))
  assert.equal(loaded.has('old.example', now), false)
})

test('文件损坏时从空记忆开始，不阻断抓取', async () => {
  const broken = await memory('{not json')
  assert.equal(broken.has('en.wikipedia.org'), false)
  await broken.record('en.wikipedia.org', 1000)
  assert.equal(broken.has('en.wikipedia.org', 1000), true)
})

test('未知版本只读不写，避免覆盖新格式', async () => {
  const newer = '{"version":2,"hosts":{"a":{"failedAt":1}}}'
  let wrote = false
  const readOnly = await memory(newer, () => {
    wrote = true
  })
  await readOnly.record('b', 1000)
  assert.equal(wrote, false)
})

/** 装配直连失败、回退 firecrawl 成功的最小工具环境。 */
async function setupWithFs(root: string, calls: string[]): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(ToolsPlugin, {})
  await ctx.plugin(WebPlugin, { fetchProvider: 'http' })
  await ctx.plugin(FsLocal as never, { cwd: root } as never)
  await ctx.plugin(RobotsPlugin, {})
  await ctx.plugin(CheerioParser)
  applyWebTool(ctx, { fetch: true, respectRobots: false })
  ctx.web.registerFetchProvider({
    id: 'http',
    available: () => true,
    fetch: async () => {
      calls.push('http')
      throw new Error('直连 403')
    },
  })
  ctx.web.registerFetchProvider({
    id: 'firecrawl',
    available: () => true,
    fetch: async (request) => {
      calls.push('firecrawl')
      return {
        url: request.url,
        status: 200,
        contentType: 'text/html',
        text: `<html><body><article>${'统计页正文。'.repeat(60)} 当前地址 ${request.url}</article></body></html>`,
      }
    },
  })
  return ctx
}

function runFetch(ctx: Context, url: string): Promise<string> {
  return ctx.tools
    .execute([{ id: 'c1', name: 'web_fetch', arguments: { url } }], {})
    .then((outcome) => String(outcome[0]?.content ?? ''))
}

test('新进程记住直连失败主机，同主机后续抓取直接走升级后端', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-host-memory-'))
  try {
    const firstCalls: string[] = []
    const first = await setupWithFs(root, firstCalls)
    const firstContent = await runFetch(first, 'https://en.wikipedia.org/wiki/A')
    assert.match(firstContent, /已改用 firecrawl 重抓/)
    assert.deepEqual(firstCalls, ['http', 'firecrawl'])

    const saved = await readFile(join(root, '.dsh/memory/fetch-hosts.json'), 'utf8')
    assert.match(saved, /en\.wikipedia\.org/)

    const secondCalls: string[] = []
    const second = await setupWithFs(root, secondCalls)
    const secondContent = await runFetch(second, 'https://en.wikipedia.org/wiki/B')
    assert.match(secondContent, /已改用 firecrawl 重抓/)
    assert.deepEqual(secondCalls, ['firecrawl'], '跨进程记忆命中，第一次抓该主机也应跳过直连')

    const otherCalls: string[] = []
    const other = await setupWithFs(root, otherCalls)
    await runFetch(other, 'https://example.com/page')
    assert.deepEqual(otherCalls, ['http', 'firecrawl'], '其他主机不受影响')
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('persist=false 时不写记忆文件，只在当前进程记住', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-host-memory-off-'))
  try {
    const calls: string[] = []
    const ctx = new Context()
    await ctx.plugin(ToolsPlugin, {})
    await ctx.plugin(WebPlugin, { fetchProvider: 'http' })
    await ctx.plugin(FsLocal as never, { cwd: root } as never)
    await ctx.plugin(RobotsPlugin, {})
    await ctx.plugin(CheerioParser)
    applyWebTool(ctx, { fetch: true, respectRobots: false, persist: false })
    ctx.web.registerFetchProvider({
      id: 'http',
      available: () => true,
      fetch: async () => {
        calls.push('http')
        throw new Error('直连 403')
      },
    })
    ctx.web.registerFetchProvider({
      id: 'firecrawl',
      available: () => true,
      fetch: async (request) => {
        calls.push('firecrawl')
        return {
          url: request.url,
          status: 200,
          contentType: 'text/html',
          text: `<html><body><article>${'统计页正文。'.repeat(60)} ${request.url}</article></body></html>`,
        }
      },
    })

    await runFetch(ctx, 'https://en.wikipedia.org/wiki/A')
    await runFetch(ctx, 'https://en.wikipedia.org/wiki/B')
    assert.deepEqual(calls, ['http', 'firecrawl', 'firecrawl'])

    await assert.rejects(readFile(join(root, '.dsh/memory/fetch-hosts.json'), 'utf8'))
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})
