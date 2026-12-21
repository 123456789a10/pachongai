/**
 * robots.txt 获取、缓存与判定（`ctx.robots`）。
 *
 * 判定遵循 RFC 9309：分组按最长 UA 匹配选取，规则按最长模式匹配、同长 Allow 优先。
 * 只做判定，不发起业务请求；抓取仍由 `ctx.web` 的 provider 完成。
 *
 * @module @coridis/robots
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import type {} from '@coridis/web'
import z from '@deepseek-ai/schemastery'

declare module '@deepseek-ai/cordis' {
  interface Context {
    robots: RobotsPolicy
  }
}

export interface RobotsRule {
  readonly allow: boolean
  /** 原始模式，可能含 `*` 或以 `$` 结尾。 */
  readonly pattern: string
}

export interface RobotsGroup {
  readonly agents: readonly string[]
  readonly rules: readonly RobotsRule[]
  readonly crawlDelayMs?: number
}

export type RobotsReason = 'allowed' | 'disallowed' | 'no-robots' | 'robots-unavailable' | 'unsupported-scheme'

export interface RobotsVerdict {
  readonly allowed: boolean
  readonly reason: RobotsReason
  /** 命中的规则模式，便于审计。 */
  readonly pattern?: string
  readonly crawlDelayMs?: number
  readonly robotsUrl?: string
  /** 是否来自缓存。 */
  readonly cached?: boolean
}

export interface Config {
  /** 对外声明的 UA，必须与真实请求的 UA 一致。 */
  userAgent?: string
  /** 拉取 robots.txt 的超时（ms）。 */
  timeoutMs?: number
  /** 缓存有效期（ms）。 */
  ttlMs?: number
  /** 5xx 或网络错误时的默认判定。 */
  onError?: string
}

export const Config: z<Config> = z.object({
  userAgent: z.string().default('coridis-bot/0.1'),
  timeoutMs: z.number().step(1).min(1).default(5_000),
  ttlMs: z.number().step(1).min(1).default(3_600_000),
  onError: z.string().default('deny'),
})

/** 把 robots 模式转成正则：`*` 匹配任意串，结尾 `$` 锚定行尾。 */
function toRegExp(pattern: string): RegExp {
  let body = pattern
  let anchored = false
  if (body.endsWith('$')) {
    anchored = true
    body = body.slice(0, -1)
  }
  const escaped = body
    .split('*')
    .map((segment) => segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${escaped}${anchored ? '$' : ''}`)
}

/** 解析 robots.txt 为分组列表；无法识别的行直接忽略。 */
export function parseRobots(text: string): RobotsGroup[] {
  const groups: RobotsGroup[] = []
  let agents: string[] = []
  let rules: RobotsRule[] = []
  let crawlDelayMs: number | undefined
  let pendingAgent = false

  const flush = (): void => {
    if (agents.length > 0) groups.push({ agents, rules, crawlDelayMs })
    agents = []
    rules = []
    crawlDelayMs = undefined
  }

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split('#')[0]?.trim() ?? ''
    if (!line) continue
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const field = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()

    if (field === 'user-agent') {
      if (!pendingAgent) flush()
      agents.push(value.toLowerCase())
      pendingAgent = true
      continue
    }

    pendingAgent = false
    if (agents.length === 0) continue
    if (field === 'disallow') rules.push({ allow: false, pattern: value })
    else if (field === 'allow') rules.push({ allow: true, pattern: value })
    else if (field === 'crawl-delay') {
      const seconds = Number(value)
      if (Number.isFinite(seconds) && seconds >= 0) crawlDelayMs = Math.round(seconds * 1000)
    }
  }
  flush()
  return groups
}

/**
 * 提取 robots.txt 中的 `Sitemap:` 指令。
 *
 * 与 `User-agent` 分组无关，可以出现在文件任意位置（RFC 9309 允许），
 * 所以单独扫描而不是塞进分组；值按原样返回，调用方负责解析成绝对地址。
 */
export function parseSitemaps(text: string): string[] {
  const sitemaps: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split('#')[0]?.trim() ?? ''
    if (!line) continue
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const field = line.slice(0, colon).trim().toLowerCase()
    if (field !== 'sitemap') continue
    const value = line.slice(colon + 1).trim()
    if (value && !sitemaps.includes(value)) sitemaps.push(value)
  }
  return sitemaps
}

/** 选出适用于该 UA 的分组：最长子串匹配优先，`*` 兜底。 */
export function pickGroup(groups: readonly RobotsGroup[], userAgent: string): RobotsGroup | undefined {
  const ua = userAgent.toLowerCase()
  let best: { groups: RobotsGroup[]; score: number } | undefined
  for (const group of groups) {
    for (const agent of group.agents) {
      const score = agent === '*' ? 0 : ua.includes(agent) ? agent.length : -1
      if (score < 0) continue
      if (!best || score > best.score) best = { groups: [group], score }
      else if (score === best.score) best.groups.push(group)
    }
  }
  // RFC 9309：同一 UA 的多个分组规则要合并，而不是只取第一组
  if (!best) return undefined
  if (best.groups.length === 1) return best.groups[0]
  return {
    agents: best.groups.flatMap((group) => group.agents),
    rules: best.groups.flatMap((group) => group.rules),
    crawlDelayMs: best.groups.find((group) => group.crawlDelayMs !== undefined)?.crawlDelayMs,
  }
}

/** 判定单个路径；规则长度相同视为冲突，此时 Allow 优先。 */
export function matchPath(group: RobotsGroup | undefined, path: string): { allowed: boolean; pattern?: string } {
  if (!group || group.rules.length === 0) return { allowed: true }
  let best: { allow: boolean; length: number; pattern: string } | undefined
  for (const rule of group.rules) {
    if (rule.pattern === '') continue
    const regexp = toRegExp(rule.pattern)
    if (!regexp.test(path)) continue
    const length = rule.pattern.length
    if (!best || length > best.length || (length === best.length && rule.allow)) {
      best = { allow: rule.allow, length, pattern: rule.pattern }
    }
  }
  return best ? { allowed: best.allow, pattern: best.pattern } : { allowed: true }
}

interface CacheEntry {
  readonly groups: readonly RobotsGroup[]
  readonly sitemaps: readonly string[]
  readonly at: number
  readonly unavailable: boolean
}

/** 拉取失败（5xx / 网络错误）的缓存时长：远短于成功结果，给抖动留出恢复机会。 */
const UNAVAILABLE_TTL_MS = 30_000

/**
 * 本机读取 robots.txt 网络失败时，改由这个远端抓取后端代读。
 *
 * 只用 Firecrawl：它自带出口，本机连不上的站点它常常连得上；DeepSeek Fetch API
 * 实测对 robots.txt 返回 404，本机 Chrome 走的是同一条网络，也到不了。
 */
const REMOTE_ROBOTS_PROVIDER = 'firecrawl'

/** 远端代读 robots.txt 的超时：Firecrawl 排队渲染，比本机直连慢。 */
const REMOTE_ROBOTS_TIMEOUT_MS = 20_000

/** robots.txt 策略服务。 */
export class RobotsPolicy extends Service {
  static Config = Config

  private readonly userAgent: string
  private readonly timeoutMs: number
  private readonly ttlMs: number
  private readonly onError: 'deny' | 'allow'
  private readonly cache = new Map<string, CacheEntry>()

  constructor(ctx: Context, config: Config) {
    super(ctx, 'robots')
    this.userAgent = config.userAgent ?? 'coridis-bot/0.1'
    this.timeoutMs = config.timeoutMs ?? 5_000
    this.ttlMs = config.ttlMs ?? 3_600_000
    this.onError = config.onError === 'allow' ? 'allow' : 'deny'
    ctx.effect(() => () => this.cache.clear(), 'robots:cache')
  }

  /** 判定某个绝对 URL 是否允许抓取。 */
  async check(url: string, signal?: AbortSignal): Promise<RobotsVerdict> {
    let target: URL
    try {
      target = new URL(url)
    } catch {
      return { allowed: false, reason: 'unsupported-scheme' }
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return { allowed: false, reason: 'unsupported-scheme' }
    }

    const { groups, unavailable, cached, robotsUrl } = await this.load(target.origin, signal)

    if (unavailable) {
      return {
        allowed: this.onError === 'allow',
        reason: 'robots-unavailable',
        robotsUrl,
        cached,
      }
    }

    if (groups.length === 0) {
      return { allowed: true, reason: 'no-robots', robotsUrl, cached }
    }

    const group = pickGroup(groups, this.userAgent)
    const path = `${target.pathname}${target.search}`
    const matched = matchPath(group, path)
    return {
      allowed: matched.allowed,
      reason: matched.allowed ? 'allowed' : 'disallowed',
      pattern: matched.pattern,
      crawlDelayMs: group?.crawlDelayMs,
      robotsUrl,
      cached,
    }
  }

  /** 读取 robots.txt 中声明的 Sitemap 地址；用于站点地图发现。 */
  async sitemaps(url: string, signal?: AbortSignal): Promise<{ sitemaps: readonly string[]; robotsUrl: string; cached?: boolean }> {
    let target: URL
    try {
      target = new URL(url)
    } catch {
      return { sitemaps: [], robotsUrl: '' }
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return { sitemaps: [], robotsUrl: '' }
    }
    const loaded = await this.load(target.origin, signal)
    // 相对地址按站点 origin 解析；非法值与其它主机留给调用方判断
    const sitemaps = loaded.sitemaps.flatMap((value) => {
      try {
        return [new URL(value, target.origin).toString()]
      } catch {
        return []
      }
    })
    return { sitemaps, robotsUrl: loaded.robotsUrl, cached: loaded.cached }
  }

  private async load(
    origin: string,
    signal?: AbortSignal,
  ): Promise<{ groups: readonly RobotsGroup[]; sitemaps: readonly string[]; unavailable: boolean; cached: boolean; robotsUrl: string }> {
    const robotsUrl = `${origin}/robots.txt`
    const hit = this.cache.get(origin)
    // 拉取失败只记一小会儿：一次网络抖动不该把整轮都锁死在该站点之外。
    // 实测 github.com/robots.txt 正常时 80–340 ms，抖动时超过 5 秒超时；
    // 若沿用成功结果的一小时 TTL，这次抖动会让之后每次抓取都被判为不可达。
    const ttl = hit?.unavailable ? Math.min(this.ttlMs, UNAVAILABLE_TTL_MS) : this.ttlMs
    if (hit && Date.now() - hit.at < ttl) {
      return { groups: hit.groups, sitemaps: hit.sitemaps, unavailable: hit.unavailable, cached: true, robotsUrl }
    }

    const local = AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(this.timeoutMs)])
    let localText: string | undefined
    try {
      const response = await fetch(robotsUrl, {
        signal: local,
        redirect: 'follow',
        headers: { 'user-agent': this.userAgent },
      })
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        this.cache.set(origin, { groups: [], sitemaps: [], at: Date.now(), unavailable: false })
        return { groups: [], sitemaps: [], unavailable: false, cached: false, robotsUrl }
      }
      if (response.ok) localText = await response.text()
    } catch {
      // 调用方取消时不代表站点不可达，不能把一次取消记成 30 秒的不可用
      if (signal?.aborted) {
        return { groups: [], sitemaps: [], unavailable: true, cached: false, robotsUrl }
      }
    }
    if (localText !== undefined) {
      const groups = parseRobots(localText)
      const sitemaps = parseSitemaps(localText)
      this.cache.set(origin, { groups, sitemaps, at: Date.now(), unavailable: false })
      return { groups, sitemaps, unavailable: false, cached: false, robotsUrl }
    }
    // 本机读不到（网络异常、超时、5xx/429）时，远端后端可能读得到同一份 robots.txt
    // （例如本机连不上 youtube.com，Firecrawl 的出口连得上）。拿到文本仍按同一套规则判定，
    // 不改变 robots 语义；远端也失败或读不到规则时仍判为不可用。
    const remoteText = await this.loadRemote(robotsUrl, signal)
    if (remoteText !== undefined) {
      // 空分组同样是合法 robots.txt（只有注释或 Sitemap 声明），表示全站允许
      const groups = parseRobots(remoteText)
      const sitemaps = parseSitemaps(remoteText)
      this.cache.set(origin, { groups, sitemaps, at: Date.now(), unavailable: false })
      return { groups, sitemaps, unavailable: false, cached: false, robotsUrl }
    }
    // 远端代读期间被调用方取消，同样不代表站点不可达，不写入不可用缓存
    if (signal?.aborted) {
      return { groups: [], sitemaps: [], unavailable: true, cached: false, robotsUrl }
    }
    this.cache.set(origin, { groups: [], sitemaps: [], at: Date.now(), unavailable: true })
    return { groups: [], sitemaps: [], unavailable: true, cached: false, robotsUrl }
  }

  /** 经远端抓取后端读取 robots.txt；没有可用后端、读取失败或拿到明显不是 robots.txt 的错误页时返回 undefined。 */
  private async loadRemote(robotsUrl: string, signal?: AbortSignal): Promise<string | undefined> {
    const web = this.ctx.get('web')
    if (!web) return undefined
    const provider = web.fetchProviders().find((item) => item.id === REMOTE_ROBOTS_PROVIDER)
    if (!provider?.available()) return undefined
    const timeout = AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(REMOTE_ROBOTS_TIMEOUT_MS)])
    try {
      const result = await web.fetch({ url: robotsUrl, provider: REMOTE_ROBOTS_PROVIDER }, timeout)
      // 远端后端对 404 也返回 200 页面（如 Cloudflare R2 的 Error 404 / Object not found），
      // 若不校验，空规则会被当成「全站允许」，等于把站点错误页误判成授权。只有内容
      // 不像错误页时才采信；纯注释的合法 robots.txt 仍按空规则处理。
      return looksLikeRobots(result.text) ? result.text : undefined
    } catch {
      return undefined
    }
  }
}

/** 粗略排除明显不是 robots.txt 的响应（空文本、HTML 页面、404/Page Not Found 错误页）。 */
function looksLikeRobots(text: string): boolean {
  if (!text.trim()) return false
  const head = text.slice(0, 400)
  if (/<html[\s>]|<!doctype\s+html/i.test(head)) return false
  return !/^\s*(?:#+\s*)?(?:Error\s*4\d\d|Page\s*Not\s*Found|404\s*Not\s*Found|Object\s*not\s*found)\b/im.test(head)
}

export default RobotsPolicy
