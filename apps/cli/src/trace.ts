/**
 * 一轮对话的工具轨迹：录制、折叠摘要与展开明细。
 *
 * 数据来自观测桥的 `obs/tool-start` / `obs/tool-end`，不读内核实现。
 *
 * @module @coridis/cli/trace
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@coridis/obs-event-bridge'
import {
  bold,
  boxBottom,
  boxLine,
  boxTop,
  dim,
  faint,
  green,
  red,
  replyWidth,
  teal,
  truncateWidth,
  wrapText,
} from './theme.js'
import { renderMarkdown } from './markdown.js'

export interface ToolTrace {
  readonly id: string
  readonly name: string
  readonly args: unknown
  result?: string
  isError?: boolean
  durationMs?: number
}

export interface TurnTrace {
  readonly steps: number
  readonly tools: readonly ToolTrace[]
  readonly startedAt: number
  readonly endedAt: number
}

export interface TurnRecord {
  readonly user: string
  readonly answer: string
  readonly trace: TurnTrace
}

export interface TraceHooks {
  /** 本轮第一次工具调用前触发，用于打印轨迹顶部边框。 */
  onOpen?: () => void
  onStart?: (tool: ToolTrace) => void
  onEnd?: (tool: ToolTrace) => void
}

export interface TraceRecorder {
  reset(): void
  snapshot(steps: number, startedAt: number): TurnTrace
}

/** 订阅观测桥事件，按轮收集工具调用。 */
export function createTraceRecorder(ctx: Context, hooks: TraceHooks = {}): TraceRecorder {
  const pending = new Map<string, ToolTrace>()
  let tools: ToolTrace[] = []

  ctx.on('obs/tool-start', (call) => {
    if (tools.length === 0) hooks.onOpen?.()
    const tool: ToolTrace = { id: call.id, name: call.name, args: call.arguments }
    pending.set(call.id, tool)
    tools.push(tool)
    hooks.onStart?.(tool)
  })

  ctx.on('obs/tool-end', (call, result, durationMs) => {
    const tool = pending.get(call.id)
    if (!tool) return
    pending.delete(call.id)
    tool.result = result.content
    tool.isError = result.isError
    tool.durationMs = durationMs
    hooks.onEnd?.(tool)
  })

  return {
    reset() {
      tools = []
      pending.clear()
    },
    snapshot(steps, startedAt) {
      return { steps, tools: [...tools], startedAt, endedAt: Date.now() }
    },
  }
}

/** 压平并截断一个值，用于单行展示。 */
export function compactJson(value: unknown, max = 72): string {
  let text: string
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)
  } catch {
    text = String(value)
  }
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`
}

function firstLine(text: string, max: number): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`
}

/**
 * 版心内的折行内容，最多占 `maxLines` 行，超出时在末行收尾。
 *
 * 实时轨迹里的 URL 与错误原因是最需要看清的部分，按宽度截断会把它们切掉半截；
 * 但结果正文可能很长，不能任由它把卡片撑开，所以两边都要有一道上限。
 *
 * 续行缩进两格，与首行标记之后的文字对齐；否则续行从第 1 列起排，看起来像另一条日志。
 */
function wrapped(content: string, maxLines: number): string[] {
  const width = replyWidth()
  const lines = wrapText(content, width - 4).map((line, index) => (index === 0 ? line : `  ${line}`))
  if (lines.length <= maxLines) return lines.map((line) => boxLine(line, width))
  const kept = lines.slice(0, maxLines)
  kept[maxLines - 1] = truncateWidth(`${kept[maxLines - 1]!}…`, width - 4)
  return kept.map((line) => boxLine(line, width))
}

/**
 * 每个工具只展示最有用的那个参数。
 *
 * 直接打印参数 JSON 会把整段 HTML（`html_extract` 的输入）塞进轨迹，
 * 既挤爆一行又完全读不懂；这里按工具名挑字段，长值由调用方截断。
 */
export function summarizeArgs(name: string, args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>
  const str = (value: unknown): string => (typeof value === 'string' ? value : '')
  switch (name) {
    case 'web_fetch':
      return str(a.url)
    case 'web_search':
      return Array.isArray(a.queries) ? a.queries.map(String).join(' | ') : str(a.query)
    case 'crawl_pages':
      return [str(a.url), a.max_pages ? `${a.max_pages} 页` : ''].filter(Boolean).join(' · ')
    case 'html_extract': {
      const fields =
        a.fields && typeof a.fields === 'object'
          ? Object.keys(a.fields as Record<string, unknown>).join('/')
          : ''
      return [str(a.item_selector) || str(a.selector), fields].filter(Boolean).join(' · ')
    }
    case 'export_rows':
      return str(a.path) || str(a.filename)
    case 'read':
      return str(a.path)
    default:
      return compactJson(args, 60)
  }
}

/** 工具轨迹卡的顶部边框。 */
export function formatTraceOpen(): string {
  return boxTop(bold('工具'), replyWidth())
}

/**
 * 工具开始执行的实时行。
 *
 * 固定一行：名称 + 关键参数摘要，超出宽度就截断。折行会让一次调用占掉三四行，
 * 多个工具并行时轨迹会彻底读不出顺序。
 */
export function formatToolStart(tool: ToolTrace): string[] {
  const width = replyWidth()
  const head = `${teal('◐')} ${bold(tool.name)}`
  const room = Math.max(0, width - 6 - tool.name.length)
  const summary = summarizeArgs(tool.name, tool.args)
  const tail = summary && room > 8 ? ` ${dim(truncateWidth(summary, room))}` : ''
  return [boxLine(`${head}${tail}`, width)]
}

/**
 * 工具结束的实时行。
 *
 * 默认折叠：只留名称与耗时。抓取结果动辄成段正文，摊在轨迹里既读不完也挤掉上下文，
 * 需要细节时用 Shift+Tab 或 `/history` 展开。失败是例外，原因必须当场看见。
 */
export function formatToolEnd(tool: ToolTrace, overwrite = false): string[] {
  const mark = tool.isError ? red('✗') : green('✓')
  const seconds = tool.durationMs === undefined ? '' : ` ${(tool.durationMs / 1000).toFixed(1)}s`
  const head = `${mark} ${bold(tool.name)}${faint(seconds)}`
  const width = replyWidth()
  const line = tool.isError
    ? wrapped(`${head}${faint(' · ')}${dim(firstLine(tool.result ?? '', 300))}`, 2)[0]!
    : boxLine(head, width)
  // 上一条打印的就是这次调用的开始行时，回退一行覆盖它，避免同名两行
  return [overwrite ? `\u001b[1A\r\u001b[2K${line}` : line]
}

/** 工具轨迹卡的底边，右下角只留折叠摘要。 */
export function formatTraceClose(trace: TurnTrace): string {
  return boxBottom(traceSummary(trace))
}

/** 折叠摘要：步数、工具数与耗时。 */
export function traceSummary(trace: TurnTrace): string {
  const seconds = ((trace.endedAt - trace.startedAt) / 1000).toFixed(1)
  return `${trace.steps} 步 · ${trace.tools.length} 个工具 · ${seconds}s`
}

/** 展开一轮的工具明细，不含标题，供边框复用。 */
export function formatTraceBody(trace: TurnTrace): string[] {
  if (trace.tools.length === 0) return ['（本轮没有调用工具）']

  const lines: string[] = []
  trace.tools.forEach((tool, position) => {
    const mark = tool.isError ? red('✗') : green('✓')
    const seconds = tool.durationMs === undefined ? '' : ` · ${(tool.durationMs / 1000).toFixed(1)}s`
    lines.push(`${position + 1}. ${mark} ${bold(tool.name)}${faint(seconds)}`)
    lines.push(`   ${faint('参数')} ${dim(truncateWidth(compactJson(tool.args, 200), replyWidth() - 12))}`)
    if (tool.result) {
      lines.push(`   ${faint('结果')} ${dim(truncateWidth(firstLine(tool.result, 400), replyWidth() - 12))}`)
    }
  })
  return lines
}

/** 展开一轮的工具明细。 */
export function formatTraceDetails(trace: TurnTrace, index?: number): string {
  const title = index === undefined ? '工具轨迹' : `第 ${index} 轮 · 工具轨迹`
  return [
    `${bold(title)} ${faint(`· ${traceSummary(trace)}`)}`,
    ...formatTraceBody(trace),
  ].join('\n')
}

/** 历史菜单的一项：左侧是编号与用户输入，右侧是折叠摘要。 */
export function historyItem(turn: TurnRecord, index: number): { label: string; note: string } {
  return { label: `${index + 1}. ${firstLine(turn.user, 36)}`, note: traceSummary(turn.trace) }
}

/** 历史条目发生的日期与时刻，用于区分跨天与重启前的记录。 */
function stamp(at: number): string {
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 历史菜单里带时间的摘要；`at` 缺省时只有折叠摘要。 */
export function historyNote(turn: TurnRecord & { readonly at?: number }): string {
  const summary = traceSummary(turn.trace)
  return turn.at === undefined ? summary : `${stamp(turn.at)} · ${summary}`
}

/** 历史列表：编号、用户输入与折叠摘要。 */
export function formatHistoryList(turns: readonly (TurnRecord & { readonly at?: number })[]): string {
  if (turns.length === 0) return '最近 7 天还没有对话历史。'
  return turns
    .map((turn, index) => {
      const item = historyItem(turn, index)
      return `${item.label}  ${faint(`· ${historyNote(turn)}`)}`
    })
    .join('\n')
}

/** 展开一轮的用户输入、回答与工具明细。 */
export function formatTurnRecord(turn: TurnRecord, index: number): string {
  // 与实时回复同样渲染 Markdown，否则标题、粗体与链接会把原始标记露出来
  const answer = renderMarkdown(turn.answer, replyWidth() - 4)
  return [
    `${bold(`第 ${index} 轮`)} ${faint(`· ${traceSummary(turn.trace)}`)}`,
    `${teal('›')} ${turn.user}`,
    [`${green('●')} ${answer[0] ?? ''}`, ...answer.slice(1)].join('\n'),
    formatTraceDetails(turn.trace),
  ].join('\n\n')
}
