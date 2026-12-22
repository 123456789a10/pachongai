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
import { parseSiteCookies, siteCookieFor, type SiteCookie, type WebFetchProvider, type WebFetchRequest, type WebFetchResult } from '@coridis/web'
import { baseChromeFlags, renderInteractive } from './cdp.js'

export { baseChromeFlags, renderInteractive, parseCookiePairs } from './cdp.js'

const run = promisify(execFile)

export interface Config {
  /** Chrome 可执行文件路径。 */
  binaryPath?: string
  /** 虚拟时间预算：等待渲染与请求收敛的上限（ms）。 */
  virtualTimeBudgetMs?: number
  /** Chrome 自身的页面加载超时（ms）；缺省与虚拟时间预算相同。 */
  pageTimeoutMs?: number
  /** 进程级超时（ms）。 */
  timeoutMs?: number
  /** 导出的 DOM 字节上限。 */
  maxHtmlBytes?: number
  /** 真实请求使用的 UA，应与 `robots.userAgent` 保持一致。 */
  userAgent?: string
  /** 请求声明的语言；缺省中文优先。某些站点按它判定站点语言，缺失英文会直接 404。 */
  acceptLanguage?: string
  /** 额外传给 Chrome 的参数。 */
  extraArgs?: string[]
  /** 读取本机账号站点会话 Cookie 的环境变量名；值为域名到 Cookie 头的 JSON 对象。 */
  siteCookiesEnv?: string
  /** 由插件入口解析后传入的会话 Cookie；不从 YAML 配置。 */
  siteCookies?: readonly SiteCookie[]
}

export const Config: z<Config> = z.object({
  binaryPath: z.string().default('google-chrome'),
  virtualTimeBudgetMs: z.number().step(1).min(500).default(12_000),
  pageTimeoutMs: z.number().step(1).min(500).default(15_000),
  timeoutMs: z.number().step(1).min(1_000).default(40_000),
  maxHtmlBytes: z.number().step(1).min(1).default(8_000_000),
  userAgent: z.string().default('coridis-bot/0.1'),
  acceptLanguage: z.string().default('zh-CN,zh;q=0.9'),
  extraArgs: z.array(z.string()).default([]),
  siteCookiesEnv: z.string().default('CORIDIS_SITE_COOKIES'),
})

/** 串行队列：Chrome 单实例内存开销大，默认不并发。 */
let queue: Promise<unknown> = Promise.resolve()

function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task)
  queue = next.catch(() => undefined)
  return next
}

/** 无头 Chrome 的启动参数；`--timeout` 必须存在，见下方注释。 */
export function buildArgs(options: {
  url: string
  budgetMs: number
  pageTimeoutMs: number
  userAgent: string
  acceptLanguage?: string
  extraArgs?: readonly string[]
}): string[] {
  return [
    ...baseChromeFlags(),
    `--virtual-time-budget=${options.budgetMs}`,
    // 页面持续发请求时虚拟时间可能一直不收敛，`--dump-dom` 会永久挂住；
    // Chrome 自带的导航超时兜底，超时后照常导出当前 DOM。
    `--timeout=${options.pageTimeoutMs}`,
    `--user-agent=${options.userAgent}`,
    // Chrome 默认发 `en-US,en`；只做中文的站点会据此返回 404 而不是页面内容
    `--accept-lang=${options.acceptLanguage ?? 'zh-CN,zh;q=0.9'}`,
    ...(options.extraArgs ?? []),
    '--dump-dom',
    options.url,
  ]
}

/**
 * CDP 模式下的启动参数。
 *
 * 不带 `--dump-dom`、`--virtual-time-budget` 与 `--timeout`：后两者只服务于
 * `--dump-dom`，在 CDP 模式下会让新建的页面目标立即失效（会话报
 * `Session with given id not found`）。超时由 CDP 侧的 `timeoutMs` / `pageTimeoutMs` 控制。
 */
export function buildInteractiveArgs(options: {
  userAgent: string
  acceptLanguage?: string
  extraArgs?: readonly string[]
}): string[] {
  return [
    ...baseChromeFlags(),
    `--user-agent=${options.userAgent}`,
    `--accept-lang=${options.acceptLanguage ?? 'zh-CN,zh;q=0.9'}`,
    // 调试端口交给系统分配，配合临时 profile 避免多个进程争用同一端口
    '--remote-debugging-port=0',
    ...(options.extraArgs ?? []),
  ]
}

export class ChromeRenderProvider implements WebFetchProvider {
  readonly id = 'chrome'

  private readonly binary: string
  private readonly budget: number
  private readonly pageTimeoutMs: number
  private readonly timeoutMs: number
  private readonly maxHtmlBytes: number
  private readonly userAgent: string
  private readonly acceptLanguage: string
  private readonly extraArgs: readonly string[]
  private readonly siteCookies: readonly SiteCookie[]
  private probed: boolean | undefined

  constructor(config: Config) {
    this.binary = config.binaryPath ?? 'google-chrome'
    this.budget = config.virtualTimeBudgetMs ?? 12_000
    this.pageTimeoutMs = config.pageTimeoutMs ?? this.budget
    this.timeoutMs = config.timeoutMs ?? 40_000
    this.maxHtmlBytes = config.maxHtmlBytes ?? 8_000_000
    this.userAgent = config.userAgent ?? 'coridis-bot/0.1'
    this.acceptLanguage = config.acceptLanguage ?? 'zh-CN,zh;q=0.9'
    this.extraArgs = config.extraArgs ?? []
    this.siteCookies = config.siteCookies ?? []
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
    const actions = request.actions ?? []
    const cookie = siteCookieFor(this.siteCookies, request.url)
    // `--dump-dom` 没有注入 Cookie 的入口；带站点会话时与 actions 一样走 CDP，
    // 在导航前用 Network.setCookies 设好，否则拿到的是未登录页。
    if (actions.length > 0 || cookie) {
      return serial(async () => {
        if (!this.available()) {
          throw new Error(`渲染 provider 不可用：找不到 ${this.binary}`)
        }
        const args = buildInteractiveArgs({
          userAgent: this.userAgent,
          acceptLanguage: this.acceptLanguage,
          extraArgs: this.extraArgs,
        })
        const rendered = await renderInteractive({
          binary: this.binary,
          launchArgs: args,
          url: request.url,
          actions,
          timeoutMs: this.timeoutMs,
          pageTimeoutMs: this.pageTimeoutMs,
          maxHtmlBytes: this.maxHtmlBytes,
          signal,
          ...(cookie ? { cookies: cookie } : {}),
        })
        return {
          url: request.url,
          status: 200,
          contentType: 'text/html; rendered',
          text: rendered.html,
          finalUrl: rendered.finalUrl,
        }
      })
    }
    return serial(async () => {
      if (!this.available()) {
        throw new Error(`渲染 provider 不可用：找不到 ${this.binary}`)
      }
      const args = buildArgs({
        url: request.url,
        budgetMs: this.budget,
        pageTimeoutMs: this.pageTimeoutMs,
        userAgent: this.userAgent,
        acceptLanguage: this.acceptLanguage,
        extraArgs: this.extraArgs,
      })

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
  const cookiesEnv = config.siteCookiesEnv ?? 'CORIDIS_SITE_COOKIES'
  const provider = new ChromeRenderProvider({
    ...config,
    siteCookies: parseSiteCookies(process.env[cookiesEnv]),
  })
  return ctx.web.registerFetchProvider(provider)
}
