/**
 * 面向模型的 `web_fetch` 工具（消费 `ctx.web` 与 `ctx.robots`）。
 *
 * 本包只拥有 schema、参数校验、输出裁剪与展示，不 import 任何具体 provider。
 * provider 缺失时工具仍然可见，调用时返回结构化错误，普通失败不结束 turn。
 *
 * 抓取前先过 `ctx.robots`：判定不允许时**不发起请求**，直接返回跳过原因。
 * `web_search` 由 [`@coridis/tool-web-search`](../tool-web-search/) 提供。
 *
 * @module @coridis/tool-web
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@coridis/tools'
import type {} from '@coridis/web'
import type { WebFetchAction, WebFetchResult } from '@coridis/web'
import type {} from '@coridis/robots'
import type {} from '@coridis/html'
import type { HtmlImage } from '@coridis/html'
import type { Agent } from '@coridis/agent'
import { markAuxiliary, type LlmImagePart } from '@coridis/llm'
import type { FileSystem } from '@coridis/fs'
import { HostMemory } from './host-memory.js'

export const name = 'tool-web'

export const inject = ['tools', 'web', 'robots', 'html']

export interface Config {
  /** 是否注册 `web_fetch`。 */
  fetch?: boolean
  /** 单次工具调用超时（ms）。 */
  timeoutMs?: number
  /** `web_fetch` 输出的字符上限；回执会整段进入下一轮请求，默认按一篇文章的长度取。 */
  fetchMaxOutputChars?: number
  /** 是否在抓取前判定 robots.txt。 */
  respectRobots?: boolean
  /** 正文短于该字数视为「没抓到内容」，自动换渲染后端重试。0 表示关闭。 */
  thinTextChars?: number
  /** 抓取图片地址时是否调用当前会话模型读取图上的文字。 */
  recognizeImages?: boolean
  /** 识图总预算（ms）；独立于 `timeoutMs`，识图比抓取慢得多。 */
  recognizeTimeoutMs?: number
  /** 直连失败主机的记忆文件路径；留空关闭跨进程记忆。 */
  memoryPath?: string
  /** 是否把直连失败主机写入磁盘；关闭后只在当前进程内记住。 */
  persist?: boolean
}

export const Config: z<Config> = z.object({
  fetch: z.boolean().default(true),
  timeoutMs: z.number().step(1).min(1).default(30_000),
  fetchMaxOutputChars: z.number().step(1).min(1).default(30_000),
  respectRobots: z.boolean().default(true),
  thinTextChars: z.number().step(1).min(0).default(400),
  recognizeImages: z.boolean().default(true),
  recognizeTimeoutMs: z.number().step(1).min(1).default(60_000),
  memoryPath: z.string().default('.dsh/memory/fetch-hosts.json'),
  persist: z.boolean().default(true),
})

/** 正文区配图清单的上限：图片多由头像、图标堆出来，全列会淹没正文。 */
const MAX_PAGE_IMAGES = 12

/** 单张图片的识图尝试次数：总预算内最多试两次，快速失败时用剩余预算再试。 */
const RECOGNIZE_ATTEMPTS = 2

/** 识图给最终作答留的余量：任务预算快用完时提前收手，不把整轮拖过平台限时。 */
const ANSWER_RESERVE_MS = 20_000

/** 剩余预算低于该值时不再发起抓取或识图；再等下去只会撞上平台限时。 */
const MIN_TOOL_MS = 5_000

/** `@coridis/task-budget` 可选提供的服务形状；该插件不在时返回 undefined。 */
interface TaskBudgetLike {
  remaining(): number | undefined
  reserve?(): number | undefined
}

/** 本轮作答预留（ms）：任务预算按实测模型响应给出，拿不到时用固定余量。 */
function answerReserve(ctx: { get(name: string): unknown }): number {
  const budget = ctx.get('taskBudget') as TaskBudgetLike | undefined
  return budget?.reserve?.() ?? ANSWER_RESERVE_MS
}

/** 识图提示：转写文字优先，其次才是图像内容。 */
function visionPrompt(url: string): string {
  return (
    `这是从 ${url} 抓取到的图片。请完整转写图片中的所有文字，保持原有的顺序、` +
    '编号与行列关系（例如榜单名次与对应名称要逐行对上），并简要说明图像本身画了什么。' +
    '若图片是折线图、柱状图等数据图表，还要逐项列出坐标轴名称与刻度、图例，' +
    '以及每个横轴刻度上各条曲线的取值（按「横轴值：系列A=数值，系列B=数值」逐行给出），' +
    '不要只概述趋势。只输出识别结果，不要寒暄。'
  )
}

/**
 * 识图正文里混入模型推理过程或续写交接话术的特征，只看开头。
 *
 * 推理模型在输出预算被思考占满时可能被续写插件追问，续写请求会把「上一条被截断、
 * 请续写」的交接话术带进正文：模型于是把复述提示、自问自答的推理过程当成识别结果
 * 写出来。这种文本不是图上内容，不能当作识图结果交给主模型；命中两项以上才判，
 * 避免图本身的文字偶然包含某个词时误伤。
 */
const REASONING_LEAK_PATTERNS = [
  /上一条(?:回复|消息)/u,
  /请续写|从断掉的地方/u,
  /不要重复已经写出|不要重新开头/u,
  /只输出识别结果|不要寒暄/u,
  /完整转写图片(?:中的)?所有文字/u,
  /(?:原始|用户的?)要求[:：]/u,
  /(?:我们|我)需要从图片(?:中)?(?:提取|读取|估算)/u,
  /(?:让我|我来)(?:先|仔细|看看|分析)/u,
  /没有(?:实际)?内容[？?]/u,
  /\bLet me\b/u,
  /\bI need to\b/u,
  /\bWe need to\b/u,
  /\bThe user\b/u,
]

/** 判断识图正文是否混入了模型推理过程（而非图上文字）。 */
export function looksLikeModelReasoning(text: string): boolean {
  const head = text.slice(0, 400)
  let hits = 0
  for (const pattern of REASONING_LEAK_PATTERNS) {
    if (!pattern.test(head)) continue
    hits += 1
    if (hits >= 2) return true
  }
  return false
}

/** 只有 HTML 需要转正文；Markdown 与纯文本原样交出。 */
function isHtml(contentType: string | undefined, text: string): boolean {
  return /html/i.test(contentType ?? '') || /^\s*<(!doctype|html)/i.test(text)
}

/** 已知能同时产出正文与 HTML 的抓取后端，骨架抓取时优先问它们。 */
const HTML_CAPABLE = ['http', 'chrome', 'firecrawl']

/**
 * 正文不足时的重抓顺序。
 *
 * 直连（`http`）零成本、无配额，且中文政府站与新闻站多为服务端渲染，直连就能
 * 拿到完整 HTML，实测 73～733 ms，因此排在第一位。它拿不到依赖 JS 渲染的内容，
 * 那时再升级。
 *
 * 第二位是 Firecrawl：它自带的出口既能执行 JS，也能穿过 Cloudflare 这类验证。
 * 实测 UNESCO 世界遗产中心页面，Chrome 等 15.1 秒只拿到「请稍候…」验证页，
 * Firecrawl 1.5 秒拿回 16,488 字正文；懂车帝列表页 Chrome 渲染 2.9 秒后 0 字，
 * Firecrawl 3.6 秒拿到正文。按次计费、有配额上限，但只在直连拿到空壳时才用，
 * 一次升级换掉一次必然失败的重抓，是划算的。
 *
 * Chrome 排最后：本机渲染不要钱、不限次，但慢且对上述两类站点无效，
 * 只在 Firecrawl 不可用（未配 Key 或额度耗尽）时兜底。
 *
 * `deepseek-fetch-api` 不参与升级：实测 UNESCO、懂车帝、BIPM 三页全部 404，
 * 它只按次计费、拿不回渲染内容，连"备胎"都不合格。
 */
const UPGRADE_ORDER = ['http', 'firecrawl', 'chrome']

/** 计数正文里真正有内容的字符，用于判断静态抓取是否只拿到页脚骨架。 */
export function contentChars(text: string): number {
  return text.replace(/\s+/gu, '').length
}

/**
 * 正文里长度够、像标题的链接数。
 *
 * 绝对字数分不出「服务端渲染但内容少」和「列表靠 JS 拼出来、只剩导航」：
 * 中国政府网最新政策页清洗后有 491 字，看着不算空，但那 491 字全是页眉页脚，
 * 49 个链接里只有 4 个超过 8 字。服务端渲染的同类页面有 16～254 个长链接
 * （统计局 59、财政部 27、中新网 254），因此长链接数比总字数可靠得多。
 */
export function substantiveLinks(html: string): number {
  const anchors = html.match(/<a\b[^>]*>([\s\S]*?)<\/a>/gi) ?? []
  return anchors.filter((anchor) => {
    const label = anchor.replace(/<[^>]+>/g, '').replace(/\s+/gu, '').length
    return label >= 8
  }).length
}

/**
 * 判定「只拿到空壳」。
 *
 * 判据是「没有像标题的链接，正文也不多」。只看字数会漏掉最典型的一类：
 * 中国政府网最新政策页清洗后还有 491 字，看着不算空，但那全是页眉页脚——
 * 49 个链接里只有 4 个超过 8 字。反过来，长链接一旦有十几个，就说明条目已经
 * 渲染出来了（实测统计局 59、财政部 27、中新网 254），不必再看字数。
 *
 * 字数门槛取两倍：短公告、单条通知可能只有一两百字，但也不会长链接稀少，
 * 这里放宽是为了宁可多给一次机会，也不把真实内容判成空壳。
 */
export function looksShell(html: string, text: string, thinTextChars: number): boolean {
  return substantiveLinks(html) < 8 && contentChars(text) < thinTextChars * 2
}

/**
 * 页面本身就是拦截墙的特征：验证中心、安全检测、登录墙、云防护提示页。
 * 渲染后端不做反爬对抗，这类页面原样交回，必须在这里判为失败，
 * 否则模型会把「请完成验证」当成正文引用。
 *
 * Cloudflare 的中文挑战页标题是「请稍候…」，正文只讲「正在进行安全验证」，
 * 不含「人机验证」等词；UNESCO 世界遗产中心实测就返回这一页，若不识别，
 * 模型会把「请稍候」当成抓到的正文，反复重试同一地址。
 */
const BLOCKED = /人机验证|验证中心|安全检测|访问异常|异常访问|请求存在异常|存在异常|captcha|verify you are (?:a )?human|access denied|请先登录|登录后查看|扫码登录|二维码已失效|正在进行安全验证|请稍候…|Enable JavaScript and cookies to continue|由 Cloudflare 提供的性能和安全服务/i

/** 拦截页判定：只看正文开头，正文正常的长页面里偶尔出现「请登录」不算。 */
export function isBlockedPage(text: string): boolean {
  return BLOCKED.test(text.slice(0, 400))
}

/**
 * 站点返回的通用错误页判定：YouTube 的 `Error 401 (Bad Request)!!1`、
 * Firecrawl 抓 us.youtubers 返回的 Cloudflare R2「Error 404 / Object not found」（328 字）、
 * viewstats 的「Page Not Found」（1414 字）都属于这一类。错误页整页很短、
 * 开头就是错误标记；搜索页开头偶尔也带 401 片段，但后面有实际结果，按正文长度排掉。
 */
export function isErrorPage(text: string): boolean {
  const head = text.slice(0, 400)
  // 404 / Page Not Found 出现在整页开头时，后面附带的推荐卡片、导航再长也是错误页
  // （viewstats 的 Page Not Found 实测 1334 字），不能按字数一刀切排掉
  if (/^\s*(?:#\s*)?(?:Error\s*404|404\s*Not\s*Found|Page\s*Not\s*Found)\b/i.test(head)) return true
  if (contentChars(text) >= 1_000) return false
  if (/Error 401 \(Bad Request\)|\*\*401\.\*\* That['’]s an error/i.test(head)) return true
  // Cloudflare R2 的对象缺失页：标题 Error 404，正文「Object not found」「does not exist」
  return /Error\s*404/i.test(head) && /Object not found|does not exist|not publicly accessible/i.test(text)
}

/** 抓到 200 但正文为空：SPA 还没挂载或页面自行跳走，等同于没抓到。 */
export function isEmptyPage(text: string): boolean {
  return contentChars(text) === 0
}

/** 从 URL 取小写主机名；无法解析时返回 undefined。 */
function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return undefined
  }
}

/** 路径或查询串以 .pdf 结尾的地址；下载入口常写成 `/get?id=7&name=report.pdf`。 */
function isPdfUrl(url: string): boolean {
  return /\.pdf$/i.test(url.split(/[?#]/)[0] ?? '') || /\.pdf(?:$|[&#])/i.test(url)
}

/**
 * 把后端自身的超时异常改成可操作的中文回执。
 *
 * 直连的 12 秒、Firecrawl 自身的超时都是原生 AbortSignal 中止，原样透传时模型
 * 只看到一句英文 `The operation was aborted due to timeout`，不知道是超时、
 * 更不知道下一步该换来源。PDF 地址还会在白等 12 秒后重复下载，单独说明。
 */
export function normalizeTimeoutError(error: unknown, url: string): unknown {
  if (!(error instanceof Error)) return error
  const timeoutLike =
    error.name === 'TimeoutError' || /aborted due to timeout|operation was aborted/i.test(error.message)
  if (!timeoutLike) return error
  return new Error(
    isPdfUrl(url)
      ? `抓取超时：${url}\n` +
          '该地址是 PDF，需要整份下载后在本机抽取文字；文件较大或站点较慢时在下载时限内没有下完，已中止。\n' +
          '不要重新下载同一地址：改用 web_search 找摘要，或改抓同站点的 HTML 页面、该文件的说明页。'
      : `抓取超时：${url}\n` +
          '抓取后端在等待响应时超时，已中止。这通常是目标站点响应慢或后端排队，不是地址本身被禁止；' +
          '不要立刻重抓同一地址，可改用其他来源、web_search 摘要，或稍后重试。',
  )
}

/**
 * 抖音分享页地址 → 对应的公开用户主页。
 *
 * 短链 `v.douyin.com/xxx` 会 302 到 `www.iesdouyin.com/share/user/<数字>?sec_uid=...`，
 * 那个分享页只有一段 JS 空壳（无论直连还是带 Cookie），而 `www.douyin.com/user/<sec_uid>`
 * 带站点 Cookie 就是完整的公开主页。落点 URL 自带 `sec_uid`，拼回来即可。
 */
export function douyinProfileUrl(url: string): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (!/(^|\.)iesdouyin\.com$/i.test(parsed.hostname)) return undefined
  if (!/^\/share\/user\//i.test(parsed.pathname)) return undefined
  const secUid = parsed.searchParams.get('sec_uid')?.trim()
  if (!secUid || !/^MS4wLjABAAAA[\w-]+$/u.test(secUid)) return undefined
  return `https://www.douyin.com/user/${secUid}`
}

/** 路径以常见图片扩展名结尾的地址。 */
export function isImageUrl(url: string): boolean {
  try {
    return /\.(?:png|jpe?g|gif|webp|bmp|avif)$/i.test(new URL(url).pathname)
  } catch {
    return false
  }
}

interface FetchArgs {
  url: string
  provider?: string
  /** `outline` 返回结构骨架；默认 `text` 返回清洗后的正文。 */
  format?: string
  /** 隐藏 DOM 交互动作：点击、滚动、等待后抽取。只由 chrome 渲染后端执行。 */
  actions?: Array<{
    type?: string
    selector?: string
    times?: number
    wait_ms?: number
  }>
}

/** 把工具参数里的交互动作规整成接缝契约。非法动作类型直接报错，不静默忽略。 */
function parseActions(raw: FetchArgs['actions']): WebFetchAction[] | undefined {
  if (!raw || raw.length === 0) return undefined
  const actions: WebFetchAction[] = []
  for (const item of raw) {
    const type = String(item.type ?? '').toLowerCase()
    if (type === 'click' || type === 'scroll' || type === 'wait') {
      actions.push({
        type,
        selector: item.selector,
        times: item.times,
        waitMs: item.wait_ms,
      })
      continue
    }
    throw new Error(`不支持的交互动作：${String(item.type)}（可用 click、scroll、wait）`)
  }
  return actions
}

/**
 * 图床缩略图地址 → 同一张图的更大尺寸地址。
 *
 * 新浪图床（`*.sinaimg.cn`）把尺寸写在路径第一段：`/middle/` 是 388×690 的缩略图，
 * 页面通常只嵌缩略图，小字会被模型读错。这里升到 `/mw690/`（690×1227）：
 * 实测两张粉丝榜海报在 mw690 下中文昵称全部读对，而 `/large/` 原图约 1.6 MB，
 * base64 后 2 MB 以上，识图单张就要 20 秒以上，并发时直接撞上工具超时。
 */
export function largerImageUrl(url: string): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (!/\.sinaimg\.cn$/i.test(parsed.hostname)) return undefined
  const match = /^\/(?:thumbnail|small|bmiddle|middle|thumb150|square|orj360|orj480)(\/.+)$/i.exec(
    parsed.pathname,
  )
  if (!match) return undefined
  parsed.pathname = `/mw690${match[1]}`
  return parsed.toString()
}

/** 注册 `web_fetch`。 */
export function apply(ctx: Context, config: Config): void {
  if (config.fetch === false) return

  const timeoutMs = config.timeoutMs ?? 30_000
  const respectRobots = config.respectRobots !== false
  const thinTextChars = config.thinTextChars ?? 400
  const limit = config.fetchMaxOutputChars ?? 30_000
  const recognizeImages = config.recognizeImages !== false
  const recognizeTimeoutMs = config.recognizeTimeoutMs ?? 60_000
  /** 正在跑的会话句柄：识图要沿用它的 provider 与模型，而不是写死某个后端。 */
  let active: Agent | undefined
  /**
   * 本轮已经交回过的正文，按 URL 记。
   *
   * 回执会整段进入后续每一步的请求，同一页交回两次就是双倍上下文；实测一轮里
   * 模型会改个选择器或换个说法再抓一次同一地址。第二次起只回一句「正文已在上文」，
   * 省下的不只是这次抓取，而是此后每一步的输入。
   */
  const seen = new Map<string, string>()
  /**
   * 本轮识图失败过的图片地址（不含 provider）。
   *
   * 识图失败后模型常改 `provider` 重抓同一张图，记账键里的 provider 不同就绕过了
   * 去重，再白等一轮完整预算；按图片地址单独记一份，换后端也直接回指针。
   */
  const recognizeFailed = new Set<string>()
  /**
   * 本轮内直连（`http`）已经失败或超时过的主机。
   *
   * 跑分网络里维基百科、社区站等主机直连每次都要等满超时才轮到 Firecrawl，
   * 同一题的多次抓取会反复付这笔等待；记住一次，之后同主机的页面直接走升级候选。
   */
  const directFailedHosts = new Set<string>()
  // 跨进程记住直连走不通的主机：跑分每题一个独立进程，进程内的集合带不过去，
  // 维基百科这类主机每道题都要重新等满 12 秒超时。拿不到文件系统时只在当前进程记住。
  const memoryPath = config.memoryPath ?? '.dsh/memory/fetch-hosts.json'
  let hostMemory: Promise<HostMemory | undefined> | undefined
  const loadHostMemory = (): Promise<HostMemory | undefined> => {
    if (config.persist === false || memoryPath.length === 0) return Promise.resolve(undefined)
    hostMemory ??= (async () => {
      const fs = ctx.get('fs') as FileSystem | undefined
      if (!fs) return undefined
      try {
        return await HostMemory.open(
          async () => {
            const target = fs.resolve(memoryPath)
            const info = await fs.stat(target)
            if (!info || info.type !== 'file') return undefined
            return (await fs.readText(target)).text
          },
          async (text) => {
            await fs.writeText(fs.resolve(memoryPath), text)
          },
        )
      } catch {
        return undefined
      }
    })()
    return hostMemory
  }

  // 新一轮开始时清空：跨轮复用会让模型在追问里拿不到本该重发的正文。
  ctx.effect(
    () =>
      ctx.on('agent/status', (agent, status) => {
        if (status !== 'running') return
        active = agent
        seen.clear()
        recognizeFailed.clear()
        directFailedHosts.clear()
      }),
    'tool-web:seen',
  )

  /**
   * 识图模型调用：把图上的文字取回来；图片为内容块，只存在于这次内部请求。
   *
   * 识图慢的是模型接口而非抓取：单张图常要 14～19 秒，偶尔挂起。
   * 总预算 `recognizeTimeoutMs` 内最多试两次：每次都用剩余的全部时间，
   * 快速失败（如没有返回文字）还能再试一次，等到超时则不再重试。
   * `budgetMs` 是本次调用给识图留的可用时间：任务预算紧时只给剩下的量，
   * 不让识图把整轮拖过平台限时；最终作答要留出余量。
   */
  const recognize = async (
    image: { mediaType: string; data: string },
    url: string,
    signal: AbortSignal,
    budgetMs = recognizeTimeoutMs,
  ): Promise<string> => {
    const llm = ctx.get('llm') as {
      defaultProvider: string
      stream(request: unknown, s: AbortSignal): AsyncIterable<{ type: string; text?: string; reason?: string }>
    } | undefined
    if (!llm) {
      throw new Error(
        `该地址返回一张图片（${image.mediaType}），但当前没有加载模型服务，无法读取图中文字。` +
          '请让部署配置加载 `@coridis/llm` 与对应适配器后再试。',
      )
    }
    const part: LlmImagePart = { type: 'image', mediaType: image.mediaType, data: image.data }
    const request = markAuxiliary({
      provider: active?.provider ?? llm.defaultProvider,
      model: active?.model ?? '',
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: visionPrompt(url) }, part],
        },
      ],
      maxTokens: 2048,
    })
    // 识图比抓取慢得多（一张 690 宽的长图要 10～20 秒），不共用抓取的 30 秒超时，
    // 调用方取消时仍要跟着取消。每次尝试都用剩余预算，避免把 20 秒才返回的识图
    // 在 18 秒处掐断；快速失败时剩余时间还够，才再试一次。
    const totalMs = Math.max(1, Math.min(recognizeTimeoutMs, budgetMs))
    const deadline = Date.now() + totalMs
    let problem = '超过等待时间'
    let elapsed = 0
    for (let attempt = 0; attempt < RECOGNIZE_ATTEMPTS; attempt += 1) {
      const left = deadline - Date.now()
      if (left <= 0) break
      const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(left)])
      const startedAt = Date.now()
      let text = ''
      try {
        for await (const chunk of llm.stream(request as never, attemptSignal)) {
          if (chunk.type === 'text-delta') text += chunk.text ?? ''
        }
        const trimmed = text.trim()
        if (trimmed && !looksLikeModelReasoning(trimmed)) return trimmed
        problem = trimmed ? '模型输出了推理过程而不是识图结果' : '模型没有返回文字'
      } catch (error) {
        if (signal.aborted) throw error
        // 超时中止前已流式收到部分文字时，保住这部分，别整段丢弃再等一轮；
        // 混入推理过程的文字不是图上内容，不能当识图结果交回。
        const partial = text.trim()
        if (partial && !looksLikeModelReasoning(partial)) return partial
        problem = attemptSignal.aborted ? '超过等待时间' : (error instanceof Error ? error.message : String(error))
      }
      elapsed += Date.now() - startedAt
    }
    throw new Error(
      `图片已成功抓取（${image.mediaType}），但识图模型没有返回可用结果（${problem}，共等待 ${Math.max(1, Math.round(elapsed / 1000))} 秒）。` +
        '这是模型接口暂时繁忙或超时，不是图片地址本身的问题；本轮先不要立刻重抓同一图片地址，' +
        '换 provider 也不会重新识图；可换用其他来源（如文字版榜单、别的统计页），或稍后对同一图片地址再次调用 web_fetch。',
    )
  }

  /** 把图片结果升级成同一图床的更大尺寸图；取不到、没更大或 robots 不允许时保留缩略图。 */
  const upgradeImage = async (
    result: WebFetchResult,
    url: string,
    signal: AbortSignal,
    provider?: string,
  ): Promise<WebFetchResult> => {
    const larger = largerImageUrl(url)
    if (!larger || larger === url) return result
    if (respectRobots) {
      const verdict = await ctx.robots.check(larger, signal)
      if (!verdict.allowed) return result
    }
    try {
      // 显式指定后端的调用沿用同一个后端：换后端可能多计一次费，甚至拿不到大图
      const bigger = await ctx.web.fetch({ url: larger, ...(provider ? { provider } : {}) }, signal)
      if (bigger.image && bigger.image.data.length > (result.image?.data.length ?? 0)) return bigger
    } catch (error) {
      if (signal.aborted) throw error
    }
    return result
  }

  /** 把页面上的图片变成绝对地址并去重；只保留 http(s)，图注随地址保留。 */
  const resolveImages = (raw: readonly HtmlImage[], baseUrl: string): { url: string; caption?: string }[] => {
    const out: { url: string; caption?: string }[] = []
    const seenUrl = new Set<string>()
    for (const item of raw) {
      let absolute: string
      try {
        absolute = new URL(item.src, baseUrl).toString()
      } catch {
        continue
      }
      if (!/^https?:/i.test(absolute) || seenUrl.has(absolute)) continue
      seenUrl.add(absolute)
      out.push(item.caption ? { url: absolute, caption: item.caption } : { url: absolute })
    }
    return out
  }

  /**
   * 把抓取结果转成可读正文：HTML 走解析（并附页面配图清单），Markdown 原样。
   * 返回的 `body` 只含正文，配图清单与 JSON-LD 单独放在 `extras`，
   * 好让空壳判定只看真正的内容。
   */
  const toText = async (
    result: { contentType?: string; text: string },
    baseUrl: string,
  ): Promise<{ body: string; extras: string[] }> => {
    if (!isHtml(result.contentType, result.text)) return { body: result.text, extras: [] }
    const page = await ctx.html.text(result.text)
    const body = page.title ? `${page.title}\n\n${page.text}` : page.text
    const extras: string[] = []
    if (page.structured) extras.push(`[结构化数据 JSON-LD]\n${page.structured}`)
    const images = resolveImages(page.images ?? [], baseUrl)
    if (images.length > 0) {
      const shown = images.slice(0, MAX_PAGE_IMAGES)
      const more = images.length > shown.length ? `\n(共 ${images.length} 张，仅列出前 ${shown.length} 张)` : ''
      const lines = shown.map((item) => `- ${item.url}${item.caption ? `（图注：${item.caption}）` : ''}`).join('\n')
      extras.push(
        `[页面图片]\n${lines}${more}\n` +
          '正文若称内容（如榜单、表格、数据）只以图片发布，可用 web_fetch 打开上面的图片地址读取图中文字。' +
          '一张图需要识图时约 10～20 秒，若要看多张图，下一步在同一条消息里同时发起多个 web_fetch（一次最多 4 个并行），不要一张张串行等待；' +
          '按图注挑与问题直接相关的图片，不要读无关配图。',
      )
    }
    return { body, extras }
  }

  /**
   * 默认后端常常只拿到服务端渲染的骨架：栏目列表全靠 JS 填充时，
   * 静态 HTML 里只剩页脚版权信息，但照样返回 200。这时换渲染后端重抓，
   * 比让模型自己发现「内容为空、再指定 provider=chrome」少一轮往返。
   */
  const fetchPage = async (
    url: string,
    requested: string | undefined,
    signal: AbortSignal,
    actions?: readonly WebFetchAction[],
  ): Promise<{
    result: Awaited<ReturnType<typeof ctx.web.fetch>>
    text: string
    extras: string[]
    upgrade?: string
    switch?: string
    douyinProfile?: string
  }> => {
    // 交互动作只有本机 Chrome 经 DevTools 协议执行；显式指定或自动升级都走 chrome。
    if (actions && actions.length > 0) {
      if (requested && requested !== 'chrome') {
        throw new Error(
          `动作型抓取（actions）只支持 provider=chrome；当前指定了 ${requested}。` +
            '去掉 provider 让工具自动用本机 Chrome，或去掉 actions 只取静态正文。',
        )
      }
      const result = await ctx.web.fetch({ url, provider: 'chrome', actions }, signal)
      if (result.image) return { result, text: '', extras: [] }
      const { body, extras } = await toText(result, result.finalUrl || url)
      return { result, text: body, extras }
    }
    // 图片地址不走文本化后端：Firecrawl 会把 PNG 编成 Markdown 表格，
    // 数值看似完整却可能是幻觉；直连能拿回原始图片字节，交给识图读。
    if (isImageUrl(url)) {
      const result = await ctx.web.fetch({ url }, signal)
      if (result.image) {
        const upgraded = await upgradeImage(result, result.finalUrl || url, signal)
        return { result: upgraded, text: '', extras: [] }
      }
    }
    // 显式指定后端的调用尊重调用方，不做升级（图床缩略图换原图除外）
    if (requested) {
      const result = await ctx.web.fetch({ url, provider: requested }, signal)
      if (result.image) {
        const upgraded = await upgradeImage(result, result.finalUrl || url, signal, requested)
        return { result: upgraded, text: '', extras: [] }
      }
      const { body, extras } = await toText(result, result.finalUrl || url)
      return { result, text: body, extras }
    }

    // 首选后端整体失败时按成本顺序换后端：直连 403 是常见情况（政府站与 Cloudflare
    // 都爱拦），此时该问的是有自有出口的远端渲染，而不是排在注册表里的下一个。
    let result: Awaited<ReturnType<typeof ctx.web.fetch>> | undefined
    let used = ctx.web.defaultFetchProvider()
    const tried = new Set<string>(used ? [used] : [])
    const host = hostOf(url)
    const remembered = host !== undefined ? (await loadHostMemory())?.has(host) ?? false : false
    const skipDirect =
      used === 'http' &&
      host !== undefined &&
      (directFailedHosts.has(host) || remembered) &&
      !isPdfUrl(url) &&
      upgradeCandidates(tried).length > 0
    let last: unknown
    if (!skipDirect) {
      try {
        result = await ctx.web.fetch({ url }, signal)
      } catch (error) {
        if (signal.aborted) throw error
        // PDF 由直连后端本机解析，解析失败时渲染后端也不处理，不再白跑一轮
        if (isPdfUrl(url)) throw error
        if (used === 'http' && host !== undefined) {
          directFailedHosts.add(host)
          await (await loadHostMemory())?.record(host)
        }
        last = error
      }
    }
    if (result === undefined) {
      // 按成本顺序把其余候选都试一遍：首个候选（如 Firecrawl）也可能失败，还要能退到 Chrome
      const candidates = upgradeCandidates(tried)
      if (candidates.length === 0) throw last
      let settled: Awaited<ReturnType<typeof ctx.web.fetch>> | undefined
      for (const candidate of candidates) {
        tried.add(candidate.id)
        try {
          settled = await ctx.web.fetch({ url, provider: candidate.id }, signal)
          used = candidate.id
          break
        } catch (nextError) {
          if (signal.aborted) throw nextError
          last = nextError
        }
      }
      if (!settled) throw last
      result = settled
    }
    const fallback = used === ctx.web.defaultFetchProvider() ? undefined : used

    // 图片不是空壳：交给调用方识图，不换后端重抓
    if (result.image) {
      const upgraded = await upgradeImage(result, result.finalUrl || url, signal)
      return { result: upgraded, text: '', extras: [], switch: fallback }
    }

    const { body: text, extras } = await toText(result, result.finalUrl || url)
    // PDF 已由直连后端抽出文字层，全文就在这里；短 PDF 不必再升级重抓
    if (isPdfUrl(url) || /pdf/i.test(result.contentType ?? '')) return { result, text, extras, switch: fallback }
    // 抖音短链的落点分享页只有 JS 空壳：不管拿没拿到内容，只要落点是分享页就换主站主页重抓，
    // 不让空壳判定把它当成普通空页交给模型。
    const douyin = result.finalUrl ? douyinProfileUrl(result.finalUrl) : undefined
    if (douyin && douyin !== url) {
      const verdict = respectRobots ? await ctx.robots.check(douyin, signal) : { allowed: true }
      if (verdict.allowed) {
        try {
          const profile = await ctx.web.fetch({ url: douyin }, signal)
          if (profile.text) {
            const { body: profileText, extras: profileExtras } = await toText(profile, douyin)
            if (!isBlockedPage(profileText) && !isErrorPage(profileText) && contentChars(profileText) > contentChars(text)) {
              return {
                result: profile,
                text: profileText,
                extras: profileExtras,
                douyinProfile: douyin,
                switch: fallback,
              }
            }
          }
        } catch (error) {
          if (signal.aborted) throw error
        }
      }
    }
    // 直连拿到的原文是判断「空壳」的依据：清洗后的正文会丢掉链接标签，
    // 只剩导航文字，看不出这一页到底有没有内容
    const shell =
      thinTextChars > 0 &&
      (isHtml(result.contentType, result.text)
        ? looksShell(result.text, text, thinTextChars)
        : contentChars(text) < thinTextChars)
    // 拦截页与站点错误页同样要升级：UNESCO 那类站点直连就能拿到 200 的验证页，
    // 正文「够长」不算空壳，但把「请稍候…」交回给模型毫无用处。
    const blocked = isBlockedPage(text) || isErrorPage(text)
    if (!shell && !blocked) return { result, text, extras, switch: fallback }

    // 按 UPGRADE_ORDER 依次试，取第一个能给出更完整正文的后端；失败过的后端不再问一遍。
    // 升级的判据是「比当前更好」：越过拦截页，或正文明显更长。
    for (const renderer of upgradeCandidates(tried)) {
      tried.add(renderer.id)
      try {
        const rendered = await ctx.web.fetch({ url, provider: renderer.id }, signal)
        const { body: renderedText, extras: renderedExtras } = await toText(rendered, rendered.finalUrl || url)
        // 重抓也拿不到更完整的内容时换下一个，不假装升级成功
        if (isBlockedPage(renderedText) || isErrorPage(renderedText)) continue
        if (contentChars(renderedText) <= contentChars(text) && !blocked) continue
        return {
          result: rendered,
          text: renderedText,
          extras: renderedExtras,
          upgrade: renderer.id,
          switch: fallback,
        }
      } catch (error) {
        // 取消要如实抛出；其余失败换下一个后端，至少不是空手而归
        if (signal.aborted) throw error
      }
    }
    return { result, text, extras, switch: fallback }
  }

  /**
   * 可以升级到的后端，按 `UPGRADE_ORDER` 排序。
   *
   * 只认 `UPGRADE_ORDER` 里出现过的 id：`deepseek-fetch-api` 之类的后端常驻注册，
   * 但按次计费且拿不回渲染内容，不该被当成升级目标。
   */
  const upgradeCandidates = (tried: ReadonlySet<string>) =>
    UPGRADE_ORDER.map((id) => ctx.web.fetchProviders().find((item) => item.id === id))
      .filter(
        (item): item is NonNullable<typeof item> =>
          item !== undefined && item.available() && !tried.has(item.id),
      )

  /**
   * 取页面原始 HTML，供结构骨架使用。
   *
   * 默认后端（DeepSeek Fetch API）只回 Markdown，标签已丢掉，画不出骨架；
   * 因此按 `format: 'html'` 向后端要 HTML，能产出 HTML 的后端（Chrome、Firecrawl）
   * 会照办，只有都不行时才退回默认后端碰运气。
   */
  const fetchHtml = async (
    url: string,
    requested: string | undefined,
    signal: AbortSignal,
  ): Promise<Awaited<ReturnType<typeof ctx.web.fetch>>> => {
    const providers = requested
      ? [requested]
      : ctx.web.fetchProviders().filter((item) => item.available()).map((item) => item.id)
    // 已知能产出 HTML 的后端排前面，只回正文的后端放最后，问到它基本是白跑一次
    const ordered = [
      ...providers.filter((id) => HTML_CAPABLE.includes(id)),
      ...providers.filter((id) => !HTML_CAPABLE.includes(id)),
    ]
    let last: unknown
    for (const id of ordered) {
      try {
        const result = await ctx.web.fetch({ url, provider: id, format: 'html' }, signal)
        // 拿到图片就不必再问下一个后端：地址本身就是一张图，交回给调用方报错
        if (result.image) return result
        if (isHtml(result.contentType, result.text)) return result
        last = new Error(`${id} 只返回了 ${result.contentType ?? '未知类型'}`)
      } catch (error) {
        // 取消要如实抛出，换后端只会延长一次已被放弃的请求
        if (signal.aborted) throw error
        last = error
      }
    }
    throw new Error(
      `结构骨架需要 HTML，但没有可用的后端返回 HTML（${last instanceof Error ? last.message : '无可用后端'}）。可改用 provider=chrome 再试。`,
    )
  }

  ctx.effect(
    () =>
      ctx.tools.register(
        defineTool<FetchArgs, string>({
          name: 'web_fetch',
          description:
            '读取一个网页。默认返回清洗后的正文 Markdown；搜索结果里的摘要只是索引，需要引用具体数据、解释原因、核实矛盾说法时，先用本工具读正文再作答。正文后可能附 [页面图片] 清单：若正文说榜单、表格、数据等「以图片形式发布」，用 web_fetch 打开清单里的图片地址即可读取图中文字（工具会调用当前模型识图），不必另找来源。要按 CSS 选择器批量抽取时直接用 crawl_pages：选择器不匹配时它的回执会带上页面结构骨架，不必先用本工具探路。默认由 HTTP 直连抓取（零成本、最快）；直连失败、或只拿到依赖 JS 渲染的空壳或验证页时会自动升级到 Firecrawl，再退到本机 Chrome 重抓。内容藏在「加载更多」、折叠区、标签页或懒加载里时，用 actions 让本机 Chrome 先点击/滚动/等待再抽取；动作的选择器没命中会报错，可先用 format=outline 看页面结构。命中 robots.txt 禁止时不会发起请求，重复请求同一地址只会再次被拒，应换同站的公开列表页、详情页、站点地图或其他来源；若只是暂时读不到 robots.txt，回执会明确说明，优先换其他来源，不要反复重试同一地址；返回验证页或登录墙时报失败，不会绕过。频道最热门视频不要抓 YouTube 的 `/videos`（Chrome 渲染常为空，Firecrawl 也只给最新上传顺序）；改用 vidIQ `https://vidiq.com/youtube-stats/channel/@<handle>/`（首页含按播放量排序的 top videos 表）或 `https://www.viewstats.com/@<handle>` 等公开统计入口，并将 `<handle>` 换成频道实际 handle。正文里已经出现答案时直接作答，不要为了「再确认一下」重复抓取同一地址。',
          parameters: {
            type: 'object',
            properties: {
              url: { type: 'string', description: '完整 URL' },
              provider: {
                type: 'string',
                description:
                  '抓取后端：http（直连，零成本最快，默认）、firecrawl（远端渲染，适合直连只拿到空壳的站点）、chrome（本机渲染，慢但能拿到 JS 内容）；省略则用默认后端',
              },
              format: {
                type: 'string',
                enum: ['text', 'outline'],
                description:
                  'text（默认）返回正文；outline 返回带 class / id 的节点骨架。批量抽取不必先用它——crawl_pages 选择器不匹配时会自带骨架',
              },
              actions: {
                type: 'array',
                description:
                  '隐藏 DOM 交互动作，按顺序由本机 Chrome 执行后再抽取：click 点击元素（如「加载更多」、折叠区、标签页），scroll 滚动到底触发懒加载，wait 等待异步内容。只与 chrome 后端搭配；动作未命中元素会报错并提示先用 format=outline 看结构。只展开公开内容，不做登录、验证码或反爬对抗',
                items: {
                  type: 'object',
                  properties: {
                    type: { type: 'string', enum: ['click', 'scroll', 'wait'] },
                    selector: { type: 'string', description: 'click 用的 CSS 选择器' },
                    times: { type: 'number', description: '重复次数；click 默认 1（上限 10），scroll 默认 3（上限 20）' },
                    wait_ms: { type: 'number', description: '每次动作后的等待（ms），给 DOM 更新留时间' },
                  },
                  required: ['type'],
                },
              },
            },
            required: ['url'],
          },
          async execute(args, exec) {
            const url = String(args.url)
            // 本轮任务预算快用完时，本次抓取只拿到剩余时间减作答余量，
            // 已经开始的抓取也不能把整轮拖过平台限时。
            const taskLeft = (ctx.get('taskBudget') as TaskBudgetLike | undefined)?.remaining()
            const fetchTimeout = Math.min(
              timeoutMs,
              taskLeft === undefined ? timeoutMs : taskLeft - answerReserve(ctx),
            )
            if (taskLeft !== undefined && fetchTimeout < MIN_TOOL_MS) {
              return (
                `${url}\n本轮剩余时间不足以完成抓取，本次没有执行。` +
                '不要再调用工具，请立即用已经拿到的信息作答；先给出你要选的唯一答案（简短），' +
                '再补充依据与缺口，材料不足时也要在开头给出最佳猜测并标明不确定。'
              )
            }
            const toolTimer = AbortSignal.timeout(fetchTimeout)
            const signal = AbortSignal.any([exec.signal, toolTimer])
            const timedOut = (): Error => {
              const seconds = Math.max(1, Math.round(fetchTimeout / 1000))
              const reason =
                fetchTimeout < timeoutMs ? `本轮剩余时间不足，这次最多只允许 ${seconds} 秒` : `超过 ${seconds} 秒`
              return new Error(
                `抓取超时：本次 web_fetch ${reason}仍未完成，已中止。\n${url}\n` +
                  '这通常是目标站点响应慢或抓取后端排队，不是地址本身被禁止；' +
                  '不要立刻重抓同一地址，可改用其他来源、web_search 摘要，或稍后重试。',
              )
            }

            if (respectRobots) {
              const verdict = await ctx.robots.check(url, signal)
              if (!verdict.allowed) {
                const detail = verdict.pattern ? `，命中规则 ${verdict.pattern}` : ''
                const source = verdict.robotsUrl ? `（来源 ${verdict.robotsUrl}）` : ''
                // 读不到 robots.txt 是网络或远端代读失败，不是站点禁止抓取：
                // 不能写成「重复请求只会被拒」，否则模型会把一次读取失败当成整站封禁。
                if (verdict.reason === 'robots-unavailable') {
                  if (toolTimer.aborted && !exec.signal.aborted) throw timedOut()
                  throw new Error(
                    `暂时无法读取该站点的 robots.txt（${verdict.reason}）${source}\n${url}\n` +
                      '读取 robots.txt 失败，不代表站点禁止抓取；为稳妥未发起抓取请求。' +
                      '不要在本轮反复重试同一地址：先用 web_search 找其他来源或同主题的公开页面；' +
                      '只有在没有其他来源时才稍后重试本地址。',
                  )
                }
                const wholeSite = verdict.reason === 'disallowed' && verdict.pattern === '/'
                if (wholeSite) {
                  const host = hostOf(url)
                  if (host !== undefined) ctx.emit('web/site-disallowed', host, verdict.pattern ?? '/')
                }
                // 拒绝时把出路说清楚：同一站点上往往还有 robots 允许的分类页与详情页，
                // 模型看到「只会被拒」容易反复重试同一个地址。
                // 标成失败而不是成功，工具经验才会把它算进失败面；否则「被拒」在统计里
                // 等于一次成功调用，经验段永远提示不出「这个站点别硬来」。
                throw new Error(
                  `已跳过：robots.txt 不允许抓取该地址（${verdict.reason}${detail}）${source}\n${url}\n` +
                    '该路径是站点明确声明的不可抓取范围，本工具不会绕过；**重复请求同一地址只会再次被拒**。' +
                    (wholeSite
                      ? '该站点被 robots.txt 整站禁止抓取：不要换该站的其他地址重试，改用 web_search 找其他来源。'
                      : '若目标是下载入口，可改抓同一站点的分类页、详情页，或用 discover_urls 查看站点地图中列出的公开地址；' +
                        '若没有合规入口，改用 web_search 找其他来源。'),
                )
              }
            }

            if (String(args.format ?? 'text').toLowerCase() === 'outline') {
              // 骨架要从标签里画，直接向渲染后端要 HTML，省掉一次注定没用的正文抓取
              const actions = parseActions(args.actions)
              const result = await (actions
                ? ctx.web.fetch({ url, provider: 'chrome', actions }, signal)
                : fetchHtml(url, args.provider, signal)
              ).catch((error: unknown) => {
                if (exec.signal.aborted) throw error
                if (toolTimer.aborted) throw timedOut()
                throw normalizeTimeoutError(error, url)
              })
              if (result.image) {
                throw new Error(
                  `该地址返回一张图片（${result.image.mediaType}），没有可画的结构骨架；改用默认 format=text 可读取图中文字。`,
                )
              }
              const page = await ctx.html.outline(result.text)
              const outline = page.text || '(页面里没有带 class / id 的节点)'
              return `HTTP ${result.status}\n结构骨架（缩进表示层级，× n 表示同类兄弟的个数）：\n${outline}`
            }

            const actions = parseActions(args.actions)

            // 先查账再抓取：命中时直接返回，不再发起网络请求。
            // 放在抓取之后只能省上下文，省不掉一次 Chrome 渲染（最长 15 秒）或
            // 一次 Firecrawl 计费调用，而模型重抓同一地址时这两样都是纯浪费。
            // 失败同样记账：拦截与空页不会因为重试而改变。
            // 带 actions 的抓取与普通抓取结果不同（可能展开了隐藏内容），不共用同一条记录。
            // 显式指定 provider 时各自记账：默认抓取可能只拿到直连的空壳，
            // 模型改 provider 重抓同一地址时不该被「本轮已抓过」拦回去。
            const seenKey = `${args.provider ?? ''}\u0000${actions ? JSON.stringify(actions) : ''}\u0000${url}`
            const before = seen.get(seenKey)
            if (before !== undefined) {
              return (
                `${url}\n` +
                `该地址本轮已抓过（${before}），结果不会变，不再重复请求。` +
                '请改用上文那份结果，或换来源、换更具体的详情页。'
              )
            }

            const { result, text: body, extras, upgrade, switch: switched, douyinProfile } = await fetchPage(
              url,
              args.provider,
              signal,
              actions,
            ).catch((error: unknown) => {
              if (exec.signal.aborted) throw error
              if (toolTimer.aborted) throw timedOut()
              throw normalizeTimeoutError(error, url)
            })
            // 重定向可以把请求带到另一台主机、另一条路径，而 robots 判定针对的只是
            // 原地址。落点与请求地址不一致时再判一次，不把越界页面的正文交给模型。
            if (respectRobots && result.finalUrl && result.finalUrl !== url) {
              const landedVerdict = await ctx.robots.check(result.finalUrl, signal)
              if (!landedVerdict.allowed) {
                seen.set(seenKey, '被重定向到 robots 不允许的地址')
                return (
                  `${url}\n该地址被重定向到 ${result.finalUrl}，而 robots.txt 拒绝该落点` +
                  `（${landedVerdict.pattern ?? landedVerdict.reason}）。本工具不会绕过站点声明的访问限制，正文未返回。`
                )
              }
            }
            const notes = [
              actions ? '已用本机 Chrome 执行交互动作后抽取\n' : '',
              switched ? `默认后端抓取失败，已改用 ${switched} 重抓\n` : '',
              upgrade ? `正文过少或被拦截，已改用 ${upgrade} 重抓\n` : '',
              douyinProfile ? `短链落点是只有脚本的抖音分享页，已改抓对应公开主页 ${douyinProfile}\n` : '',
            ].join('')
            // 图片地址：调用当前会话模型读图，把图上的文字当作正文交给模型。
            // 工具结果只能是字符串，图片本身不能随结果回传，识图因此发生在工具内部。
            if (result.image) {
              if (!recognizeImages) {
                return `${url}\n该地址返回一张图片（${result.image.mediaType}），识图已关闭，未读取图中文字。`
              }
              // 同一张图本轮识图失败过：换 provider 也不再重试，
              // 否则模型改个 provider 就能再白等一轮完整识图预算。
              const failedKey = result.finalUrl || url
              if (recognizeFailed.has(url) || recognizeFailed.has(failedKey)) {
                return (
                  `${url}\n` +
                  '该图片本轮已识图失败过（识图失败，本轮不再重复），换 provider 也不会重新识图。' +
                  '请改用上文结果或其他来源（如文字版榜单、别的统计页）。'
                )
              }
              // 识图有自己的预算，不跟着抓取的 30 秒工具超时一起中止：
              // 识图被中途中止时那一笔请求拿不到用量，整题会被记为「用量未知」。
              // 任务预算紧时按剩余时间减作答余量裁剪，仍保证整轮按时收尾。
              const leftNow = (ctx.get('taskBudget') as TaskBudgetLike | undefined)?.remaining()
              const recognizeLeft = leftNow === undefined ? undefined : leftNow - answerReserve(ctx)
              if (recognizeLeft !== undefined && recognizeLeft <= MIN_TOOL_MS) {
                return (
                  `${url}\n图片已抓到，但剩余时间不足以完成识图，本次没有执行识图。` +
                  '不要再重抓这张图，请立即用已经拿到的信息作答；先给出你要选的唯一答案（简短），' +
                  '再补充依据与缺口。'
                )
              }
              let recognized: string
              try {
                recognized = await recognize(
                  result.image,
                  failedKey,
                  exec.signal,
                  Math.min(recognizeTimeoutMs, recognizeLeft ?? recognizeTimeoutMs),
                )
              } catch (error) {
                if (!exec.signal.aborted) {
                  // 识图失败也记账：模型若立刻按「可稍后重试」重抓同一图片，会再等一轮完整预算
                  seen.set(seenKey, '识图失败，本轮不再重复')
                  recognizeFailed.add(url)
                  recognizeFailed.add(failedKey)
                }
                throw error
              }
              const marked = recognized.length > limit ? `${recognized.slice(0, limit)}\n[已截断]` : recognized
              const head = `HTTP ${result.status} ${result.image.mediaType}（图片，已用当前模型识别图中文字）`
              seen.set(seenKey, `${marked.length} 字符（识图）`)
              return `${head}\n\n${marked}`
            }
            if (isErrorPage(body)) {
              seen.set(seenKey, '站点返回错误页')
              return (
                `${notes}抓取失败：站点返回的是错误页，而不是正文。\n${url}\n` +
                `页面提示：${body.replace(/\s+/gu, ' ').trim().slice(0, 120)}\n` +
                '换抓取后端重试同一地址通常仍是同一错误页。可改用 web_search 找同主题的其他来源，' +
                '或换同一数据在别的站点上的公开页面（例如频道统计站的榜单页）。'
              )
            }
            if (isBlockedPage(body)) {
              seen.set(seenKey, '被站点拦截：返回验证 / 登录页')
              return (
                `${notes}抓取被站点拦截：返回的是验证 / 登录页面，而不是正文，本工具不会绕过。\n${url}\n` +
                `页面提示：${body.replace(/\s+/gu, ' ').trim().slice(0, 120)}\n` +
                '重试同一地址仍会被拦。可改用 web_search 找同主题的其他来源，或改抓同一站点的公开列表页。'
              )
            }
            if (isEmptyPage(body)) {
              seen.set(seenKey, '正文为空')
              return (
                `${notes}HTTP ${result.status} ${result.contentType ?? ''}，但正文为空。\n${url}\n` +
                '页面依赖脚本渲染而抓取时仍为空白，或该地址本身没有内容。' +
                '重试同一地址通常仍是空白；可先用 web_search 确认页面是否可访问，或改抓同主题的其他来源。'
              )
            }
            const combined = [body, ...extras].join('\n\n')
            const text = combined.length > limit ? `${combined.slice(0, limit)}\n[已截断]` : combined
            const head = `${notes}HTTP ${result.status} ${result.contentType ?? ''}`
            seen.set(seenKey, `${text.length} 字符`)
            return `${head}\n\n${text}`
          },
        }),
      ),
    'tool-web:fetch',
  )
}
