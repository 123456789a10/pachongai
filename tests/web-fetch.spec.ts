/**
 * 网页请求冒烟测试：输入一个 URL，抓取页面并把 HTML 保存到磁盘。
 *
 * 用法（二选一）：
 *
 * ```sh
 * TEST_URL=https://example.com pnpm test
 * node tests/web-fetch.spec.ts https://example.com
 * ```
 *
 * 测试成功后会在标准输出打印一行 `HTML_PATH=<绝对路径>`，后续测试可以据此读取
 * 页面内容。HTML 默认下载到项目目录下的 `.local/`（已被 gitignore）；
 * 可以用 `TEST_OUTPUT_DIR` 指定其他目录，相对路径按项目根目录解析。
 *
 * 当前直接用 Node 内建 `fetch`，不经过 `ctx.web`；等 `web-fetch-http` 落地后，
 * 可以把这个测试改为注入 `HttpFetchProvider`，断言逻辑保持不变。
 */

import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUTPUT_DIR = resolve(PROJECT_ROOT, process.env.TEST_OUTPUT_DIR?.trim() || '.local')
const TIMEOUT_MS = 30_000
const USER_AGENT = 'coridis-test/0.1 (+https://github.com/)'

/** 读取输入 URL：优先 `TEST_URL`，其次 `--url=<url>`，最后位置参数。 */
export function readInputUrl(argv: readonly string[] = process.argv): string | undefined {
  const fromEnv = process.env.TEST_URL?.trim()
  if (fromEnv) return fromEnv

  const fromFlag = argv
    .find((arg) => arg.startsWith('--url='))
    ?.slice('--url='.length)
    .trim()
  if (fromFlag) return fromFlag

  return argv
    .slice(2)
    .find((arg) => !arg.startsWith('-'))
    ?.trim()
}

/** 把 URL 主机名转成安全文件名片段。 */
export function hostToFileStem(hostname: string): string {
  return hostname.replace(/[^a-zA-Z0-9.-]/g, '_') || 'page'
}

/** 解析 URL，非法输入直接作为断言失败。 */
export function parseUrl(input: string): URL {
  try {
    return new URL(input)
  } catch {
    assert.fail(`无效的 URL：${input}`)
  }
}

const inputUrl = readInputUrl()

test(
  '抓取 URL 并保存 HTML',
  { skip: inputUrl ? false : '未提供 URL：请设置 TEST_URL 或作为位置参数传入' },
  async (t) => {
    const target = parseUrl(inputUrl!)

    const response = await fetch(target, {
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        accept: 'text/html,application/xhtml+xml',
        'user-agent': USER_AGENT,
      },
    })

    const html = await response.text()
    const finalUrl = response.url || target.href
    const contentType = response.headers.get('content-type') ?? 'unknown'

    await mkdir(OUTPUT_DIR, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const file = join(OUTPUT_DIR, `${hostToFileStem(target.hostname)}-${stamp}.html`)
    await writeFile(file, html, 'utf8')

    // 无论状态码如何都先落盘，方便排查错误页面。
    console.log(`HTML_PATH=${file}`)
    t.diagnostic(`HTML 已保存：${file}`)
    t.diagnostic(`最终 URL：${finalUrl}`)
    t.diagnostic(`Content-Type：${contentType}`)
    t.diagnostic(`响应体大小：${html.length} chars`)

    assert.ok(response.ok, `请求失败：HTTP ${response.status} ${response.statusText}`)
    assert.ok(html.length > 0, '响应体为空，未保存有效 HTML')
  },
)
