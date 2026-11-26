/**
 * 基于本机 Chrome 的渲染抓取后端（注册到 `ctx.web`）。
 *
 * 与 `web-fetch-deepseek` 的区别：后者由 DeepSeek 服务端抓取并返回 Markdown，
 * 依赖 JavaScript 的页面可能拿不到内容；本 provider 用无头 Chrome 渲染后导出 DOM，
 * 因此能拿到懒加载、分页、标签页内的内容。
 *
 * 只做渲染，不做反爬对抗：不使用代理、不伪造指纹、不处理验证码。遇到人机校验
 * 页面时应原样返回，由上游判定为失败。
 *
 * @module @coridis/web-render-chrome
 */

import { type Context } from '@deepseek-ai/cordis'
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import z from '@deepseek-ai/schemastery'
import type { WebFetchProvider, WebFetchRequest, WebFetchResult } from '@coridis/web'

const run = promisify(execFile)

export interface Config {
  /** Chrome 可执行文件路径。 */
  binaryPath?: string
  /** 虚拟时间预算：等待渲染与请求收敛的上限（ms）。 */
  virtualTimeBudgetMs?: number
  /** 进程级超时（ms）。 */
  timeoutMs?: number
  /** 导出的 DOM 字节上限。 */
  maxHtmlBytes?: number
  /** 真实请求使用的 UA，应与 `robots.userAgent` 保持一致。 */
  userAgent?: string
  /** 额外传给 Chrome 的参数。 */
  extraArgs?: string[]
}

export const Config: z<Config> = z.object({
  binaryPath: z.string().default('google-chrome'),
  virtualTimeBudgetMs: z.number().step(1).min(500).default(12_000),
  timeoutMs: z.number().step(1).min(1_000).default(40_000),
  maxHtmlBytes: z.number().step(1).min(1).default(8_000_000),
  userAgent: z.string().default('coridis-bot/0.1'),
  extraArgs: z.array(z.string()).default([]),
})

/** 串行队列：Chrome 单实例内存开销大，默认不并发。 */
let queue: Promise<unknown> = Promise.resolve()

function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task)
  queue = next.catch(() => undefined)
  return next
}

class ChromeRenderProvider implements WebFetchProvider {
  readonly id = 'chrome'

  private readonly binary: string
  private readonly budget: number
  private readonly timeoutMs: number
  private readonly maxHtmlBytes: number
  private readonly userAgent: string
  private readonly extraArgs: readonly string[]
  private probed: boolean | undefined

  constructor(config: Config) {
    this.binary = config.binaryPath ?? 'google-chrome'
    this.budget = config.virtualTimeBudgetMs ?? 12_000
    this.timeoutMs = config.timeoutMs ?? 40_000
    this.maxHtmlBytes = config.maxHtmlBytes ?? 8_000_000
    this.userAgent = config.userAgent ?? 'coridis-bot/0.1'
    this.extraArgs = config.extraArgs ?? []
  }

  available(): boolean {
    if (this.probed === undefined) {
      try {
        const result = spawnSync(this.binary, ['--version'], { timeout: 5_000, encoding: 'utf8' })
        this.probed = result.status === 0 && /Chrome|Chromium/i.test(result.stdout ?? '')
      } catch {
        this.probed = false
      }
    }
    return this.probed
  }

  fetch(request: WebFetchRequest, signal: AbortSignal): Promise<WebFetchResult> {
    return serial(async () => {
      if (!this.available()) {
        throw new Error(`渲染 provider 不可用：找不到 ${this.binary}`)
      }
      const args = [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-sync',
        '--disable-default-apps',
        '--no-first-run',
        '--hide-scrollbars',
        '--mute-audio',
        // 图片与视频不参与结构抽取，关掉可显著降低内存与流量
        '--blink-settings=imagesEnabled=false',
        `--virtual-time-budget=${this.budget}`,
        `--user-agent=${this.userAgent}`,
        ...this.extraArgs,
        '--dump-dom',
        request.url,
      ]

      const { stdout } = await run(this.binary, args, {
        signal,
        timeout: this.timeoutMs,
        maxBuffer: this.maxHtmlBytes + 1_000_000,
        encoding: 'utf8',
      })

      if (stdout.length === 0) {
        throw new Error(`渲染结果为空：${request.url}`)
      }
      if (stdout.length > this.maxHtmlBytes) {
        throw new Error(`渲染结果超过上限（${stdout.length} > ${this.maxHtmlBytes} 字节）：${request.url}`)
      }

      return {
        url: request.url,
        status: 200,
        contentType: 'text/html; rendered',
        text: stdout,
      }
    })
  }
}

export const name = 'web-render-chrome'

export const inject = ['web']

export function apply(ctx: Context, config: Config): () => void {
  return ctx.web.registerFetchProvider(new ChromeRenderProvider(config))
}
