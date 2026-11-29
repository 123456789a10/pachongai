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
} from './theme.js'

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

/** 工具轨迹卡的顶部边框。 */
export function formatTraceOpen(): string {
  return boxTop(bold('工具'), replyWidth())
}

/** 工具开始执行的实时行；参数由边框按版心宽度截断。 */
export function formatToolStart(tool: ToolTrace): string {
  return boxLine(`${teal('●')} ${bold(tool.name)} ${dim(compactJson(tool.args, 400))}`)
}

/** 工具结束的实时行；结果由边框按版心宽度截断。 */
export function formatToolEnd(tool: ToolTrace): string {
  const mark = tool.isError ? red('✗') : green('✓')
  const seconds = tool.durationMs === undefined ? '' : ` ${(tool.durationMs / 1000).toFixed(1)}s`
  const preview = tool.result?.replace(/\s+/gu, ' ').trim() ?? ''
  const tail = preview ? `${faint(' · ')}${dim(preview)}` : ''
  return boxLine(`${mark} ${bold(tool.name)}${faint(seconds)}${tail}`)
}

/** 工具轨迹卡的底边，右下角带折叠摘要与展开入口。 */
export function formatTraceClose(trace: TurnTrace): string {
  return boxBottom(`${traceSummary(trace)} · ⇥ Shift+Tab 展开`)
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
  return [
    `${bold(`第 ${index} 轮`)} ${faint(`· ${traceSummary(turn.trace)}`)}`,
    `${teal('›')} ${turn.user}`,
    `${green('●')} ${turn.answer}`,
    formatTraceDetails(turn.trace),
  ].join('\n\n')
}
