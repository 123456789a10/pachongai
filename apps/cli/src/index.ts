/**
 * coridis CLI 入口。
 *
 * 组合顺序：bundle 的 patch 行 → profile（根 cordis.yml）→ 用户 `--patch` 覆盖层，
 * 同 id 整行替换，新 id 追加。`--dump-config` 打印合并后的结果。
 *
 * @module @coridis/cli
 */

import { Context } from '@deepseek-ai/cordis'
import type {} from '@coridis/session'
import type {} from '@coridis/system-prompt'
import type {} from '@coridis/agent-loop'
import type {} from '@coridis/llm'
import type { LlmPart } from '@coridis/llm'
import type {} from '@coridis/llm-retry'
import type { Agent } from '@coridis/agent'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { completePath, describeAttachments, extractAttachments, extractImageUrls, type Attachment } from './attachment.js'
import { CAPABILITY_ORDER, TERMINAL_CAPABILITIES } from './capabilities.js'
import { loadImageUrls, loadImages, renderImageFile } from './image.js'
import { loadEnv } from './env.js'
import {
  attachmentNote,
  blue,
  bold,
  box,
  displayWidth,
  failureMark,
  faint,
  hint,
  imageCard,
  imageInnerWidth,
  inputClose,
  inputCollapse,
  inputOpen,
  inputWidth,
  interactiveFrame,
  promptMark,
  red,
  renderBanner,
  replyWidth,
  teal,
  visibleWidth,
} from './theme.js'
import { formatCommandHints, matchCommands } from './commands.js'
import { historyPath, loadHistory, pruneHistory, saveHistory, type HistoryEntry } from './history.js'
import { renderMarkdown } from './markdown.js'
import { ReplyStream } from './stream.js'
import {
  createTraceRecorder,
  formatHistoryList,
  formatToolEnd,
  formatToolStart,
  formatTraceBody,
  formatTraceClose,
  formatTraceOpen,
  formatTurnRecord,
  formatTokens,
  historyItem,
  historyNote,
  traceSummary,
  type TurnRecord,
  type TurnTrace,
} from './trace.js'
import { selectMenu, type SelectItem } from './select.js'

export interface CliOptions {
  /** `chat` 进交互，`prompt` 单次执行后退出。 */
  readonly command: 'chat' | 'prompt'
  readonly profile: string
  readonly patches: readonly string[]
  readonly dumpConfig: boolean
  readonly help: boolean
  /** 非交互模式下打印工具轨迹。 */
  readonly trace: boolean
  /** prompt 待执行的任务，或 chat 的首轮消息。 */
  readonly message?: string
}

/** 用户主动取消的本轮，不是故障：调用方据此跳过错误提示。 */
export class CancelledTurn extends Error {}

/** 组合文件里的一行插件声明。 */
export interface PluginRow {
  readonly id: string
  readonly name: string
  readonly config?: Record<string, unknown>
  /** 覆盖层用它关掉某一行；组合完成后被过滤掉。 */
  readonly disabled?: boolean
}

const HERE = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = resolve(HERE, '../../..')

/** 历史窗口与存放位置；与 `.dsh` 下的其他记忆一致，落在启动目录。 */
const HISTORY_DAYS = 7
const HISTORY_STORAGE = '.dsh/history/turns.json'

function unquote(raw: string): string {
  return raw.trim().replace(/^['"]|['"]$/g, '')
}

function parseScalar(raw: string): unknown {
  const text = raw.trim()
  if (/^'.*'$/.test(text) || /^".*"$/.test(text)) return unquote(text)
  if (text === 'true') return true
  if (text === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text)
  return text
}

/** 解析 `- id/name/config` 形式的行；只认这三种键，其余忽略。 */
export function parseRows(source: string): PluginRow[] {
  const rows: PluginRow[] = []
  let current:
    | { id?: string; name?: string; config?: Record<string, unknown>; disabled?: boolean }
    | null = null
  let inConfig = false

  const flush = (): void => {
    if (current?.id && (current.name || current.disabled)) rows.push(current as PluginRow)
    current = null
    inConfig = false
  }

  for (const rawLine of source.split('\n')) {
    const line = rawLine.replace(/#.*$/, '')
    if (!line.trim()) continue
    const text = line.trim()

    if (text.startsWith('- id:')) {
      flush()
      current = { id: unquote(text.slice('- id:'.length)) }
      continue
    }
    if (!current) continue
    if (text.startsWith('name:')) {
      current.name = unquote(text.slice('name:'.length))
      inConfig = false
      continue
    }
    if (text === 'config:') {
      current.config = {}
      inConfig = true
      continue
    }
    if (text === 'disabled: true') {
      current.disabled = true
      inConfig = false
      continue
    }
    if (inConfig && current.config && text.includes(':')) {
      const at = text.indexOf(':')
      current.config[text.slice(0, at).trim()] = parseScalar(text.slice(at + 1))
    }
  }
  flush()
  return rows
}

/** 同 id 覆盖，新 id 追加，保持首次出现的顺序。 */
export function mergeRows(base: readonly PluginRow[], overlay: readonly PluginRow[]): PluginRow[] {
  const table = new Map<string, PluginRow>()
  for (const row of [...base, ...overlay]) table.set(row.id, row)
  return [...table.values()]
}

/** 解析命令行参数。 */
export function parseArgs(argv: readonly string[]): CliOptions {
  let profile = 'base'
  const patches: string[] = []
  let dumpConfig = false
  let help = false
  let trace = false
  let message: string | undefined
  const positional: string[] = []

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === '--dump-config') dumpConfig = true
    else if (arg === '--help' || arg === '-h') help = true
    else if (arg === '--trace') trace = true
    else if (arg === '--profile') profile = argv[++i] ?? profile
    else if (arg.startsWith('--profile=')) profile = arg.slice('--profile='.length)
    else if (arg === '--patch') {
      const value = argv[++i]
      if (value) patches.push(value)
    } else if (arg.startsWith('--patch=')) patches.push(arg.slice('--patch='.length))
    else if (arg === '--message') message = argv[++i]
    else if (arg.startsWith('--message=')) message = arg.slice('--message='.length)
    else if (!arg.startsWith('-')) positional.push(arg)
  }

  let command: 'chat' | 'prompt' = 'chat'
  if (positional[0] === 'prompt') {
    command = 'prompt'
    const rest = positional.slice(1).join(' ').trim()
    if (rest) message = rest
  } else if (positional[0] === 'chat') {
    const rest = positional.slice(1).join(' ').trim()
    if (rest) message = rest
  } else if (positional.length > 0) {
    // 兼容旧用法：`dsh "一句话"` 等价于 `dsh prompt "一句话"`
    command = 'prompt'
    message ??= positional.join(' ')
  }

  return { command, profile, patches, dumpConfig, help, trace, message }
}

/** 按 bundle → profile → 用户 patch 的顺序叠加组合行。 */
/**
 * 叠加顺序：`cordis.yml` → `web.yml` → `presets/<名字>.yml` → 各 `--patch`。
 *
 * `web.yml` 单独存放 Web 接缝、搜索/抓取后端与对应工具的配置，增删后端只改这一处；
 * 文件缺失表示不加载任何 Web 能力。preset 是一组覆盖行，可以改配置，也可以用
 * `disabled: true` 关掉某一行。组合完成后统一过滤掉被关掉的行，因此 preset 与
 * patch 都只是声明，不是分支。
 */
export async function compose(profile: string, patches: readonly string[]): Promise<PluginRow[]> {
  let rows = parseRows(await readFile(resolve(PROJECT_ROOT, 'cordis.yml'), 'utf8'))

  const webPath = resolve(PROJECT_ROOT, 'web.yml')
  if (existsSync(webPath)) {
    rows = mergeRows(rows, parseRows(await readFile(webPath, 'utf8')))
  }

  if (profile !== 'base') {
    const presetPath = resolve(PROJECT_ROOT, 'presets', `${profile}.yml`)
    if (!existsSync(presetPath)) {
      throw new Error(`未知 preset：${profile}（找不到 presets/${profile}.yml）`)
    }
    rows = mergeRows(rows, parseRows(await readFile(presetPath, 'utf8')))
  }

  for (const patch of patches) {
    rows = mergeRows(rows, parseRows(await readFile(resolve(PROJECT_ROOT, patch), 'utf8')))
  }

  return rows.filter((row) => !row.disabled)
}

/** 打印用法。 */
export function printUsage(): void {
  console.log(`dsh —— 插件式采集 agent

用法：
  dsh                        进入交互式聊天
  dsh prompt "任务描述"       单次执行，打印结果后退出
  dsh --dump-config          打印合并后的插件装配
  dsh prompt --trace "任务"   单次执行并打印工具轨迹
  dsh --help                 显示本帮助

选项：
  --profile <名字>            使用指定 profile（默认 base）
  --patch <文件>              追加一个覆盖层，可重复

交互模式：
  /model、/history 用方向键选择，Enter 确认
  Shift+Tab 展开最近一轮工具轨迹；Ctrl-C 取消当前任务，再按一次退出。
  文件可直接拖入终端，或用 @ 补全路径。`)
}

/** 常见模型 id。方舟的 id 带日期后缀，会随版本迭代，用 `/model` 选比记 id 可靠。 */
export const MODEL_CATALOG: Record<string, readonly string[]> = {
  anthropic: ['deepseek-v4.1-flash', 'deepseek-v4-pro', 'glm-5.3', 'kimi-k3.1-pro'],
  deepseek: ['deepseek-flash', 'deepseek-v4-pro'],
  doubao: ['doubao-seed-2-1-pro-260915', 'doubao-seed-2-1-turbo-260628'],
}

/** 把 provider 与模型拍平成可编号选择的列表。 */
export function catalogEntries(providers: readonly string[]): { provider: string; model: string }[] {
  const entries: { provider: string; model: string }[] = []
  for (const provider of providers) {
    for (const model of MODEL_CATALOG[provider] ?? []) entries.push({ provider, model })
  }
  return entries
}

/**
 * 组装一轮输入：没有图片时就是字符串，有图片时把文字放前、图片随后。
 *
 * 文字在前是因为多数模型对首块文本的注意力更强；图片顺序与用户附上的顺序一致。
 */
export function buildInput(
  text: string,
  images: readonly { mediaType: string; data: string }[],
): string | readonly LlmPart[] {
  if (images.length === 0) return text
  return [
    { type: 'text', text },
    ...images.map((image): LlmPart => ({
      type: 'image',
      mediaType: image.mediaType,
      data: image.data,
    })),
  ]
}

/**
 * 解析 `/model` 的三种写法：
 * - `/model <编号>` 按清单切换
 * - `/model <provider> <model>` 直接指定
 * - `/model` 返回 undefined，由调用方打印清单
 */
export function parseModelSelection(
  input: string,
  entries: readonly { provider: string; model: string }[],
): { provider: string; model: string } | undefined {
  const parts = input.trim().split(/\s+/)
  if (parts[0] !== '/model') return undefined
  if (parts.length === 1) return undefined

  if (parts.length === 2 && /^\d+$/.test(parts[1] ?? '')) {
    const picked = entries[Number(parts[1]) - 1]
    return picked
  }

  const provider = parts[1]
  const model = parts[2]
  if (!provider || !model) return undefined
  return { provider, model }
}

/** 解析 `/model <provider> <model>`；不完整时返回 undefined。 */
export function parseModelCommand(input: string): { provider: string; model: string } | undefined {
  const parts = input.trim().split(/\s+/)
  if (parts[0] !== '/model') return undefined
  const provider = parts[1]
  const model = parts[2]
  if (!provider || !model) return undefined
  return { provider, model }
}

/** 加载组合、启动插件树并等待退出。 */
export async function main(argv: readonly string[]): Promise<void> {
  loadEnv()
  const options = parseArgs(argv)
  if (options.help) {
    printUsage()
    return
  }
  if (options.command === 'prompt' && !options.message) {
    console.error('缺少任务内容。用法：dsh prompt "你要做的事"')
    process.exitCode = 2
    return
  }

  const rows = await compose(options.profile, options.patches)

  if (options.dumpConfig) {
    console.log(JSON.stringify({ profile: options.profile, patches: options.patches, plugins: rows }, null, 2))
    return
  }

  const ctx = new Context()
  for (const row of rows) {
    const mod = (await import(row.name)) as { default?: unknown; apply?: unknown }
    // 函数式插件必须整模块传入：cordis 要从模块上读 name / inject，
    // 只取 apply 会丢掉依赖声明，导致不等依赖就绪就执行。
    const plugin = (mod.default ?? mod) as Parameters<Context['plugin']>[0]
    await ctx.plugin(plugin, row.config ?? {})
  }

  const session = ctx.sessions.create()
  // 只有启动器知道宿主是纯文本终端；模型据此决定怎么给用户看图
  ctx.effect(
    () => ctx.systemPrompt.section({
      name: 'terminal-capabilities',
      order: CAPABILITY_ORDER,
      text: TERMINAL_CAPABILITIES,
    }),
    'cli:capabilities',
  )
  const message = options.message
  // 历史跨进程保留：启动时读回最近若干天，每轮结束后写盘。
  const turns: HistoryEntry[] = loadHistory(historyPath(HISTORY_STORAGE), HISTORY_DAYS)
  const remember = (entry: TurnRecord): void => {
    turns.push({ ...entry, at: Date.now() })
    saveHistory(historyPath(HISTORY_STORAGE), pruneHistory(turns, HISTORY_DAYS))
  }

  // Ctrl-C 先取消当前 turn，再按一次才退出（PRD FR-062：人工终止）
  let interrupted = false
  // 整轮抛错前模型已经写出的正文。撞满步数或链路失败时把它交到 stdout，
  // 比让调用方拿到「失败」而整题零分更接近目标。
  let partialAnswer: string | undefined
  const liveAgent = (): Agent | undefined => {
    const agent = ctx.agents.findBySession(session.id)
    return agent?.status === 'running' ? agent : undefined
  }
  process.on('SIGINT', () => {
    const agent = liveAgent()
    if (agent && !interrupted) {
      interrupted = true
      agent.cancel()
      return
    }
    console.log('\n已退出。')
    process.exit(130)
  })

  // prompt 模式不打印实时轨迹，保持 stdout 可被脚本消费。
  let liveTrace = false
  // 一轮之内可能有多批工具调用，每批都单独围一张卡；卡片开合状态与收口动作
  // 由 `reply` 在本轮内提供。
  let traceOpen = false
  let openTrace: () => void = () => {}
  let closeTrace: () => void = () => {}

  const recorder = createTraceRecorder(ctx, {
    onStart(tool) {
      if (!liveTrace) return
      // 第一批工具由 onOpen 处理；后续批次说明轨迹卡已经收口过，需要重开
      if (!traceOpen) openTrace()
      console.log(formatToolStart(tool).join('\n'))
    },
    onEnd(tool) {
      if (liveTrace) console.log(formatToolEnd(tool).join('\n'))
    },
  })

  // 重试等的是网络，没有可见进展；给一行提示，免得用户以为卡死。
  // prompt 模式要保住干净的 stdout，提示走 stderr。
  ctx.on('llm/retry', (info) => {
    const seconds = (info.delayMs / 1000).toFixed(0)
    const line = hint(`网络中断，${seconds}s 后重试（第 ${info.attempt + 1}/${info.maxAttempts} 次）· ${info.reason}`)
    if (liveTrace) console.log(line)
    else console.error(line)
  })

  /**
   * 内核的 `LoopAgent.send()` 把每一轮串在一条 promise 链上且失败后不再清理：
   * 某轮一旦抛错（取消或网络失败），这条链永久处于拒绝态，之后每次 submit
   * 都会立刻重放旧错误、不再真的发起请求。内核只读，只能在启动器侧绕过：
   * 把已失败的句柄从注册表移出，下一次 submit 会为同一会话新建句柄；历史
   * 存在 session 日志里，新句柄不会丢上下文。
   */
  const retireFailedAgent = (): void => {
    const failed = ctx.agents.findBySession(session.id)
    if (failed?.status !== 'failed') return
    const internal = (ctx.agents as unknown as { agents?: unknown }).agents
    if (!(internal instanceof Map)) return
    internal.delete(failed.id)
  }

  /**
   * 在终端里把图片画出来。终端没有图形协议时用半格色块近似：能看出构图与配色，
   * 但读不清小字。解码失败（GIF/WebP 首帧、损坏文件）时只留一行说明，不影响发送。
   */
  const showImages = (files: readonly Attachment[]): void => {
    for (const file of files) {
      const lines = renderImageFile(file.path, {
        maxWidth: imageInnerWidth(),
        maxHeight: Math.max(12, Math.min(40, Math.floor((process.stdout.rows || 40) / 2))),
      })
      if (!lines) {
        console.log(hint(`${file.name} 无法在终端预览，已照常发送给模型。`))
        continue
      }
      console.log(imageCard(file.name, lines, file.mediaType ?? ''))
    }
  }

  const reply = async (text: string): Promise<{ answer: string; trace: TurnTrace }> => {
    interrupted = false
    partialAnswer = undefined
    const { files, note, unresolved } = extractAttachments(text, process.cwd())
    // 宿主机是 Linux 时 Windows 路径读不到。若原样留在消息里，模型会以为文件就在本机，
    // 反复调 read 直到撞满步数；这里换成一句说明，让模型改用用户重新提供的方式
    let body = text
    if (unresolved.length > 0) {
      for (const path of unresolved) {
        console.log(failureMark(`${path} 读不到：终端运行在 Linux 上，无法访问 Windows 本地文件`))
        body = body.split(path).join('[用户提到的 Windows 路径，当前环境无法访问]')
      }
      console.log(hint('可先把文件复制到服务器，或贴一张图片的公开链接。'))
    }
    if (files.length > 0) console.log(attachmentNote(describeAttachments(files)))
    const images = files.filter((file) => file.kind === 'image')
    // 图片在终端里先画出来：用户要确认「发出去的确实是这张」，模型侧再按内容块收到原图
    if (images.length > 0) showImages(images)
    const loaded = loadImages(images.map((file) => file.path))
    for (const skip of loaded.skipped) console.log(failureMark(`${skip.path} 未发送：${skip.reason}`))

    // 图片链接直接下载成内容块：远端终端读不到用户电脑上的文件，
    // 但公开链接可以，这是「看这张图」唯一可靠的入口
    const parts = [...loaded.parts]
    const urls = extractImageUrls(body)
    if (urls.length > 0) {
      const remote = await loadImageUrls(urls, AbortSignal.timeout(20_000))
      for (const skip of remote.skipped) console.log(failureMark(`${skip.path} 未下载：${skip.reason}`))
      if (remote.parts.length > 0) {
        console.log(attachmentNote(`已下载 ${remote.parts.length} 张图片`))
        parts.push(...remote.parts)
      }
    }

    const input = buildInput(note ? `${note}\n\n${body}` : body, parts)
    const before = session.events.length
    const startedAt = Date.now()
    const since = (): TurnTrace =>
      recorder.snapshot(
        session.events.slice(before).filter((event) => event.type === 'step/start').length,
        startedAt,
      )
    const lastAnswer = (fallback: string): string => {
      const last = [...session.events].reverse().find((event) => event.type === 'assistant/message')
      return ((last?.data as { text?: string } | undefined)?.text ?? '').trim() || fallback
    }
    // 失败退场时取「最后一次真正写了正文的回复」：中断前那一步常常只说了
    // 「我再去查一下」就调工具，把它当答案交出去没有意义。
    const lastSubstantive = (): string => {
      for (let index = session.events.length - 1; index >= before; index -= 1) {
        const event = session.events[index]
        if (event?.type !== 'assistant/message') continue
        const text = ((event.data as { text?: string } | undefined)?.text ?? '').trim()
        if (text) return text
      }
      return ''
    }

    recorder.reset()
    traceOpen = false
    // 流式卡在增量到达时现画；prompt 模式保持 stdout 干净，不走这条路。
    const stream = liveTrace ? new ReplyStream(() => replyAside(startedAt)) : undefined
    // 全屏只有一种间距：卡片首尾相接，不补空行。底边与下一条顶边分别是 `╰` 与 `╭`，
    // 颜色相同时靠角标区分，不必靠空行隔开。
    closeTrace = (): void => {
      if (!traceOpen) return
      console.log(formatTraceClose(since()))
      traceOpen = false
    }
    openTrace = (): void => {
      // 说完话再调工具时，回复卡要先收口，两张卡的边框才不相交
      stream?.break()
      console.log(formatTraceOpen())
      traceOpen = true
    }
    const onDelta = (delta: string): void => {
      closeTrace()
      stream?.push(delta)
    }

    const finishCards = (trace: TurnTrace, answer: string): void => {
      if (!liveTrace) return
      if (traceOpen) {
        console.log(formatTraceClose(trace))
        traceOpen = false
      }
      // 用量标在回复卡底边：一轮最后落纸的就是这张，读起来就是本轮的合计
      const note = trace.usage ? formatTokens(trace.usage) : ''
      if (stream?.close(note)) return
      // 正文已经逐字画过一张卡（随后又调了工具，所以卡已收口），失败退场时
      // 同一段文字不能再整块画一遍；只有本轮完全没有流式正文时才补画
      if (stream?.lastPainted && stream.lastPainted === answer.trim()) return
      // 没有流式正文可画（例如本轮只有工具调用），回退到整块渲染
      showReply(answer, trace)
    }

    const stopDelta = ctx.on('llm/delta', onDelta)
    try {
      retireFailedAgent()
      await ctx.agentLoop.submit(session.id, input)

      const trace = since()
      const answer = lastAnswer('(没有回复)')
      remember({ user: text, answer, trace })
      finishCards(trace, answer)
      return { answer, trace }
    } catch (error) {
      // 失败时也要收束实时轨迹卡，并让这一轮进入历史，否则 Shift+Tab 与 /history 都找不到它
      const settled = since()
      const answer = lastSubstantive()
      partialAnswer = answer || undefined
      remember({ user: text, answer: answer || '(本轮中断)', trace: settled })
      finishCards(settled, answer || '(本轮中断)')
      // 用户主动取消不算故障：轨迹框已经收束，再报一次错误只会重复。
      if (interrupted) {
        console.log(hint('已取消本轮，再按一次 Ctrl-C 退出。'))
        console.log('')
        throw new CancelledTurn('本轮已取消')
      }
      throw error
    } finally {
      stopDelta()
    }
  }

  /** 回复卡右上角的附注：模型与耗时。 */
  const replyAside = (startedAt: number): string => {
    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
    const model = ctx.agents.findBySession(session.id)?.model
    return [model, `${seconds}s`].filter(Boolean).join(' · ')
  }

  const showReply = (answer: string, trace: TurnTrace): void => {
    const width = replyWidth()
    const seconds = ((trace.endedAt - trace.startedAt) / 1000).toFixed(1)
    const model = ctx.agents.findBySession(session.id)?.model
    const aside = [model, `${seconds}s`].filter(Boolean).join(' · ')
    const note = trace.usage ? formatTokens(trace.usage) : ''
    console.log(
      box(`${teal('✻')} ${bold('回复')}`, renderMarkdown(answer, width - 4), width, aside, note),
    )
  }

  // 单次执行：跑完即退，供脚本与 CI 使用
  if (options.command === 'prompt') {
    try {
      const { answer, trace } = await reply(message ?? '')
      if (options.trace) {
        for (const tool of trace.tools) {
          const status = tool.isError ? '失败' : '成功'
          const cost = tool.durationMs === undefined ? '-' : `${(tool.durationMs / 1000).toFixed(1)}s`
          console.log(`[工具] ${tool.name} · ${status} · ${cost} · ${JSON.stringify(tool.args)}`)
        }
        console.log('')
      }
      // 管道里保持原样，便于脚本消费；终端里走与交互模式相同的渲染
      if (process.stdout.isTTY) showReply(answer, trace)
      else console.log(answer)
      // 用量走 stderr：stdout 必须只剩答案，跑分与 CI 才拿得到干净的提交体
      if (trace.usage) console.error(`[用量] ${formatTokens(trace.usage)}`)
    } catch (error) {
      // 撞满步数或链路失败时模型可能已经写出了答案，放在 stdout 上仍能交卷；
      // 已经产出正文却整轮丢弃，等于把「答了一部分」判成「没答」。
      if (partialAnswer) {
        console.error(`[失败] ${(error as Error).message}（已交回本轮已生成的正文）`)
        console.log(partialAnswer)
        return
      }
      console.log(`[失败] ${(error as Error).message}`)
      process.exitCode = 1
    }
    return
  }

  const createPrompt = () =>
    createInterface({
      input: process.stdin,
      output: process.stdout,
      completer: (line: string) => completePath(line, process.cwd()),
      // 单独按 Esc 时不必等默认的 500ms，菜单可以立刻取消
      escapeCodeTimeout: 50,
    })
  let rl = createPrompt()

  const menuCapable = (): boolean => Boolean(process.stdin.isTTY && process.stdout.isTTY)

  // 菜单要独占 stdin：先关掉 readline，结束后再重建，避免按键被两处消费。
  const choose = async <T>(options: {
    title: string
    items: readonly SelectItem<T>[]
    initialIndex?: number
  }): Promise<T | undefined> => {
    if (!menuCapable()) return undefined
    rl.close()
    try {
      return await selectMenu(options)
    } finally {
      rl = createPrompt()
    }
  }

  const switchModel = async (
    chosen: { provider: string; model: string },
    providers: readonly string[],
  ): Promise<void> => {
    if (!providers.includes(chosen.provider)) {
      console.log(failureMark(`没有 provider ${chosen.provider}，可用：${providers.join('、')}`))
      return
    }
    const current = ctx.agents.findBySession(session.id)
    if (current) current.setModel(chosen.provider, chosen.model)
    else await ctx.agents.create({ sessionId: session.id, provider: chosen.provider, model: chosen.model })

    if (ctx.llm.isAvailable(chosen.provider)) {
      console.log(hint(`已切换到 ${chosen.provider} / ${chosen.model}`))
    } else {
      console.log(hint(`已切换到 ${chosen.provider} / ${chosen.model}，但该 provider 缺少凭据，调用会失败`))
    }
  }

  const provider = ctx.llm.defaultProvider
  const configured = rows.find((row) => row.id === 'agent-loop')?.config?.['defaultModel']
  console.log(
    renderBanner({
      session: session.id.slice(0, 8),
      model: typeof configured === 'string' ? configured : provider,
      cwd: process.cwd(),
    }),
  )
  liveTrace = true

  // 交互模式下带了首轮消息：先答一条，再进循环
  if (message) {
    try {
      await reply(message)
    } catch (error) {
      if (!(error instanceof CancelledTurn)) console.log(failureMark((error as Error).message))
    }
  }
  for (;;) {
    // 空行由各段输出自己收尾：横幅、回复卡与命令卡结尾都留一行，单行提示紧贴输入区
    let topWidth = inputWidth()
    // 顶边之后多走一行再退回来：贴边时先把屏幕向上挤一行，给输入行和底边留出位置
    process.stdout.write(`${inputOpen()}${interactiveFrame() ? '\r\n\n\u001b[1A\r' : '\n'}`)
    let answered = false
    rl.once('line', () => {
      answered = true
    })
    // 提示里当前高亮的行；列表出现时默认落在第一项，Enter 直接采用
    let hintIndex = 0
    /**
     * 底边与提示行画在输入行下方，readline 并不知道它们存在。
     *
     * 折行时必须先让 readline 按新内容重绘一次：它自己会算好第二行该落在哪，
     * 而我们的底边正占着那一行，直接补画就会把文字叠到底边上。
     * `prompt(true)` 走 readline 的重绘路径（含折行），之后再把底边补回去。
     */
    const repaintInput = (): void => {
      rl.prompt(true)
      paintBottom()
    }

    // 提示行画在输入行与下边框之间，清单和输入框是同一块，视觉上没有额外的空档。
    // \n 贴边时会滚屏，因此只用相对位移回位，不保存绝对坐标。
    const paintBottom = (): void => {
      const { cols, rows } = rl.getCursorPos()
      // 输入行由 readline 排版，按终端宽度折行；输入区的横线按版心宽度，两者各算各的
      const columns = Math.max(1, process.stdout.columns || replyWidth())
      const totalRows = Math.max(1, Math.ceil((visibleWidth(promptMark()) + displayWidth(rl.line)) / columns))
      const hints = matchCommands(rl.line)
      const lines = hints.length > 0 ? formatCommandHints(hints, replyWidth(), hintIndex) : []
      const block = lines.length + 1

      // 从光标所在行移到输入末行下方；至少下一行，避免把底边画在输入行上。
      // 跨行时同样要画底边：拖入长路径会折成两三行，若此时收起底边，
      // 输入框就只剩上边框，看起来像「下面那部分没了」。
      const down = Math.max(1, totalRows - rows)

      // 下方只预留了一行给底边，提示要几行就先挤出几行：
      // 贴底时这一步会滚屏，内容与光标一起上移，回退后位置不变。
      if (lines.length > 0) process.stdout.write(`${'\n'.repeat(lines.length)}\u001b[${lines.length}A`)

      // 清到屏幕末尾：上次残留的提示行与折行后残留的旧底边也一并抹掉
      process.stdout.write(`\u001b[${down}B\r\u001b[2K\u001b[J`)
      process.stdout.write(`${[...lines, inputClose()].join('\n')}\r`)
      process.stdout.write(`\u001b[${down + block - 1}A\r`)
      if (cols > 0) process.stdout.write(`\u001b[${cols}C`)
    }

    // 把一段内容插到输入区上方，再把输入区画回来；用于 Shift+Tab 展开轨迹。
    const printAboveInput = (text: string): void => {
      const columns = Math.max(1, process.stdout.columns || replyWidth())
      const topRows = Math.max(1, Math.ceil(topWidth / columns))
      const { rows } = rl.getCursorPos()
      process.stdout.write(`\u001b[${topRows + rows}A\r\u001b[J`)
      console.log(text)
      process.stdout.write(`${inputOpen()}\r\n\n\u001b[1A\r`)
      topWidth = inputWidth()
      rl.prompt(true)
      paintBottom()
    }

    const expandLatestTrace = (): void => {
      if (turns.length === 0) {
        printAboveInput(hint(`最近 ${HISTORY_DAYS} 天没有可展开的工具轨迹。`))
        return
      }
      const index = turns.length
      const turn = turns[index - 1]!
      if (turn.trace.tools.length === 0) {
        printAboveInput(hint('最近一轮没有调用工具。'))
        return
      }
      printAboveInput(
        `\n${box(
          `${bold(`第 ${index} 轮`)} ${faint('工具轨迹')}`,
          formatTraceBody(turn.trace),
          replyWidth(),
          traceSummary(turn.trace),
        )}\n`,
      )
    }

    // 底边由 _ttyWrite 的包装在 readline 写完之后补画：keypress 早于它写入字符，
    // 那里重画会按旧内容定位，跨行的那个字随后直接写到旧底边上。
    const onKey = (_text: string, key: { name?: string; shift?: boolean }): void => {
      if (answered) return
      if (key.shift && key.name === 'tab') expandLatestTrace()
    }

    // 提示列表的选择：上下键在命中项之间移动，Enter 采用选中命令。
    // 上下键本来归 readline 做历史导航，只能换掉它的按键入口再转发其余按键。
    // Node 26 的 readline/promises 把入口放在 Symbol(_ttyWrite) 上，没有字符串别名；
    // line / cursor 在类型上是只读的，运行时可以直接写，写完后 _refreshLine 会重画。
    const raw = rl as unknown as {
      line: string
      cursor: number
      [key: symbol]: unknown
    }
    const interceptKeys = (): (() => void) => {
      const proto = Object.getPrototypeOf(Object.getPrototypeOf(rl)) as object
      const symbol = (name: string): symbol | undefined =>
        Object.getOwnPropertySymbols(proto).find((item) => String(item) === `Symbol(${name})`)
      const writeKey = symbol('_ttyWrite')
      const refreshKey = symbol('_refreshLine')
      if (!writeKey || !refreshKey) return () => {}
      const forward = raw[writeKey] as (str: string, key?: { name?: string }) => void
      const refresh = (): void => {
        ;(raw[refreshKey] as () => void).call(rl)
      }

      raw[writeKey] = (str: string, key?: { name?: string }): void => {
        const hints = matchCommands(rl.line)
        const name = key?.name
        if (hints.length > 0 && (name === 'up' || name === 'down')) {
          const step = name === 'down' ? 1 : -1
          hintIndex = (hintIndex + step + hints.length) % hints.length
          paintBottom()
          return
        }
        if (hints.length > 0 && (name === 'return' || name === 'enter')) {
          const picked = hints[Math.min(hintIndex, hints.length - 1)]?.name
          hintIndex = 0
          if (picked) {
            raw.line = picked
            raw.cursor = picked.length
            refresh()
          }
          forward.call(rl, str, key)
          return
        }
        // 其余按键都会改动输入，命中列表随之变化，高亮回到第一项
        hintIndex = 0
        forward.call(rl, str, key)
        repaintInput()
      }

      return () => {
        raw[writeKey] = forward
      }
    }

    // 终端缩放后重绘输入区：上移到旧顶边，清掉整块再按新宽度画回来。
    const redraw = (): void => {
      if (answered) return
      const columns = Math.max(1, process.stdout.columns || replyWidth())
      const topRows = Math.max(1, Math.ceil(topWidth / columns))
      const { rows } = rl.getCursorPos()
      process.stdout.write(`\u001b[${topRows + rows}A\r\u001b[J`)
      process.stdout.write(`${inputOpen()}\r\n\n\u001b[1A\r`)
      topWidth = inputWidth()
      rl.prompt(true)
      paintBottom()
    }

    let restoreKeys: (() => void) | undefined
    const question = rl.question(promptMark()).catch(() => null)
    if (interactiveFrame()) {
      paintBottom()
      process.stdin.on('keypress', onKey)
      process.stdout.on('resize', redraw)
      restoreKeys = interceptKeys()
    }

    // question 在 stdin 已经关闭时不会返回；与 close 事件竞争，读完了就退出
    const input = await Promise.race([
      question,
      new Promise<null>((resolve) => rl.once('close', () => resolve(null))),
    ])

    if (interactiveFrame()) {
      restoreKeys?.()
      process.stdin.off('keypress', onKey)
      process.stdout.off('resize', redraw)
    }
    if (input === null) {
      if (interactiveFrame()) process.stdout.write('\n\n')
      else console.log(inputClose())
      break
    }

    // 提交后保留输入框：回车后光标停在底边框，换一行直接开始回复
    // 若底下还挂着命令提示，输出会落在提示行上，先把提示区清干净。
    // 提示行画在输入行与底边之间，抹掉它们时底边也一起没了，要就地补回来，
    // 否则卡片与输入框之间会多出提示行留下的一行空白。
    if (interactiveFrame()) {
      if (matchCommands(input).length > 0) process.stdout.write(`\r\u001b[J${inputClose()}`)
      process.stdout.write(`${inputCollapse(input)}\u001b[J`)
    } else {
      console.log(inputClose())
    }
    const line = input.trim()

    if (!line) continue
    if (line === 'exit' || line === 'quit' || line === '/exit' || line === '/quit') break

    if (line.startsWith('/')) {
      const [command, argument] = line.split(/\s+/)
      const providers = ctx.llm.listAdapters()
      const entries = catalogEntries(providers)
      const current = ctx.agents.findBySession(session.id)

      if (command === '/help') {
        console.log(
          box(
            bold('命令'),
            [
              `${blue('/model')}              方向键选择模型，Enter 切换`,
              `${blue('/history')}            方向键选择历史对话，Enter 展开`,
              `${faint('Shift+Tab')}          展开最近一轮工具轨迹`,
              `${blue('/exit')}               退出`,
              '',
              faint('/model <编号> 与 /model <provider> <model> 仍可直接指定；Ctrl+C 取消当前任务，再按一次退出。'),
            ],
            replyWidth(),
            'dsh 0.1',
          ),
        )
        console.log('')
        continue
      }

      if (command === '/history') {
        if (turns.length === 0) {
          console.log(hint(`最近 ${HISTORY_DAYS} 天还没有对话历史。`))
          continue
        }
        if (argument === undefined) {
          if (menuCapable()) {
            const items: SelectItem<number>[] = turns.map((turn, index) => {
              const item = historyItem(turn, index)
              return { label: item.label, value: index, note: historyNote(turn) }
            })
            const picked = await choose({ title: '历史对话', items, initialIndex: turns.length - 1 })
            if (picked === undefined) continue
            const index = picked + 1
            console.log(box(bold(`第 ${index} 轮`), [formatTurnRecord(turns[picked]!, index)], replyWidth()))
            continue
          }
          console.log(box(bold('历史对话'), [formatHistoryList(turns)], replyWidth()))
          continue
        }
        const index = Number(argument)
        const turn = turns[index - 1]
        if (!turn) {
          console.log(failureMark(`没有第 ${argument} 轮对话`))
          continue
        }
        console.log(box(bold(`第 ${index} 轮`), [formatTurnRecord(turn, index)], replyWidth()))
        continue
      }

      if (command === '/model') {
        const parts = line.trim().split(/\s+/)
        const chosen = parseModelSelection(line, entries)
        if (chosen) {
          await switchModel(chosen, providers)
          continue
        }
        if (parts.length > 1) {
          console.log(failureMark(`没有匹配的模型：${parts.slice(1).join(' ')}`))
          continue
        }
        if (entries.length === 0) {
          console.log(hint('没有可用的模型清单。'))
          continue
        }

        if (menuCapable()) {
          const items: SelectItem<{ provider: string; model: string }>[] = entries.map((entry) => {
            const isCurrent = current?.provider === entry.provider && current.model === entry.model
            const marks = [isCurrent ? '当前' : '', ctx.llm.isAvailable(entry.provider) ? '' : '缺凭据']
              .filter(Boolean)
              .join('  ')
            return { label: `${entry.provider} / ${entry.model}`, value: entry, note: marks }
          })
          const initialIndex = entries.findIndex(
            (entry) => entry.provider === current?.provider && entry.model === current?.model,
          )
          const picked = await choose({ title: '模型', items, initialIndex })
          if (picked) await switchModel(picked, providers)
          continue
        }

        const lines = entries.map((entry, index) => {
          const isCurrent = current?.provider === entry.provider && current.model === entry.model
          const usable = ctx.llm.isAvailable(entry.provider)
          const marks = [isCurrent ? teal('当前') : '', usable ? '' : red('缺凭据')]
            .filter(Boolean)
            .join('  ')
          return `${index + 1}. ${entry.provider} / ${entry.model}${marks ? `   ${marks}` : ''}`
        })
        console.log(box(bold('模型'), lines, replyWidth(), `${providers.length} 个 provider`))
        console.log(hint('非交互环境：用 /model <编号> 或 /model <provider> <model> 切换'))
        console.log('')
        continue
      }

      console.log(hint('未知命令，输入 /help 查看'))
      continue
    }
    try {
      await reply(line)
    } catch (error) {
      if (!(error instanceof CancelledTurn)) console.log(failureMark((error as Error).message))
    }
  }
  rl.close()
}
