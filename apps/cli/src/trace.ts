/**
 * 一轮对话的工具轨迹：录制、折叠摘要与展开明细。
 *
 * 数据来自观测桥的 `obs/tool-start` / `obs/tool-end`，不读内核实现。
 *
 * @module @coridis/cli/trace
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@coridis/obs-event-bridge'
import { bold, dim, displayWidth, faint, green, red, replyWidth, teal, truncateWidth } from './theme.js'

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

/** 一轮工具轨迹的顶部边框。 */
export function formatTraceOpen(): string {
  return `  ${faint('╭─')} ${faint('工具')}`
}

/** 工具开始执行的实时行；参数按对话区宽度截断。 */
export function formatToolStart(tool: ToolTrace): string {
  const head = `● ${tool.name} `
  const room = Math.max(8, replyWidth() - 4 - displayWidth(head))
  const args = truncateWidth(compactJson(tool.args, 400), room)
  return `  ${faint('│')} ${teal('●')} ${bold(tool.name)} ${dim(args)}`
}

/** 工具结束的实时行；结果按对话区宽度截断。 */
export function formatToolEnd(tool: ToolTrace): string {
  const mark = tool.isError ? red('✗') : green('✓')
  const seconds = tool.durationMs === undefined ? '' : ` ${(tool.durationMs / 1000).toFixed(1)}s`
  const head = `${tool.name}${seconds}`
  const room = replyWidth() - 9 - displayWidth(head)
  const flat = tool.result?.replace(/\s+/gu, ' ').trim() ?? ''
  const tail = flat.length > 0 && room > 1 ? ` · ${truncateWidth(flat, room)}` : ''
  return `  ${faint('│')} ${mark} ${bold(tool.name)}${faint(seconds)}${dim(tail)}`
}

/** 折叠摘要行，闭合工具轨迹的竖线。 */
export function formatTraceHint(trace: TurnTrace): string {
  return `  ${faint('╰─')} ${faint(`trace · ${traceSummary(trace)} · /trace 展开`)}`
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
    lines.push(`  ${position + 1}. ${mark} ${bold(tool.name)}${faint(seconds)}`)
    lines.push(`     ${faint('参数')} ${dim(compactJson(tool.args, 120))}`)
    if (tool.result) lines.push(`     ${faint('结果')} ${dim(firstLine(tool.result, 160))}`)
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

/** 历史列表：编号、用户输入与折叠摘要。 */
export function formatHistoryList(turns: readonly TurnRecord[]): string {
  if (turns.length === 0) return '还没有对话历史。'
  return turns
    .map((turn, index) =>
      `  ${index + 1}. ${firstLine(turn.user, 36)}  ${faint(`· ${traceSummary(turn.trace)}`)}`)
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
