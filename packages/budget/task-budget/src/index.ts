/**
 * 任务预算守卫：临近时限时把「停止检索、立即作答」写进提示词，硬时限后拒绝新工具调用。
 *
 * 跑分里最伤分的不是「没查到」，而是「什么都没交」：模型反复重试被 robots 拒绝的
 * 地址，把整轮拖到超时，最后连一句话都没有。超时判零分，答错至少还有部分分。
 * 这里不替模型作答，只保证它在时限内收口。
 *
 * 硬时限不是固定值：模型单次响应可能很慢（平台通道实测单步 40～57 秒），按固定
 * 「剩 N 秒停工具」会在停下后连最后那次完整响应都写不完，照样被平台杀掉。这里用
 * 本轮已观测到的最慢一次模型响应估出「作答预留」，再按剩余时间决定何时停止。
 *
 * 接入点全部来自现有扩展点：
 * - `agent/status`：记录本轮开始时刻
 * - `llm/stream` 瀑布：记录每次模型响应的实测耗时
 * - `ctx.systemPrompt.section()`：按剩余时间动态生成指令（每步组装时求值）
 * - `tools/execute` 瀑布：剩余时间低于作答预留时直接返回错误结果，迫使模型用已有信息作答
 *
 * @module @coridis/task-budget
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@coridis/agent'
import type {} from '@coridis/llm'
import type {} from '@coridis/system-prompt'
import type {} from '@coridis/tools'

declare module '@deepseek-ai/cordis' {
  interface Context {
    taskBudget: TaskBudget
  }
}

export interface TaskBudget {
  /** 本轮剩余毫秒数；尚未开始或未启用时为 undefined。 */
  remaining(): number | undefined
  /** 本轮给最终作答预留的毫秒数（作答余量）；尚未开始或未启用时为 undefined。 */
  reserve(): number | undefined
}

export const name = 'task-budget'

export const inject = ['systemPrompt', 'tools']

export interface Config {
  /** 关闭后完全不干预。 */
  enabled?: boolean
  /** 一轮的总预算（ms）；应与外部的单题超时一致或略小。 */
  totalMs?: number
  /** 剩余时间低于该值时开始催收口（ms）。 */
  warnMs?: number
  /** 作答预留的保底下限（ms）；模型响应很快时也不小于它。 */
  minReserveMs?: number
  /** 作答预留的上限（ms）；避免极端慢的一次响应把阈值抬到超过整轮预算。 */
  maxReserveMs?: number
  /** 实测最慢响应乘上该倍数再算预留；模型偶尔会明显慢于平时。 */
  reserveFactor?: number
}

export const Config: z<Config> = z.object({
  enabled: z.boolean().default(true),
  totalMs: z.number().step(1).min(1_000).default(180_000),
  warnMs: z.number().step(1).min(0).default(70_000),
  minReserveMs: z.number().step(1).min(0).default(25_000),
  maxReserveMs: z.number().step(1).min(0).default(90_000),
  reserveFactor: z.number().min(0).default(1.5),
})

/**
 * 硬时限后工具回执的内容：说清原因，并给出唯一可走的路。
 *
 * 还要明确要求「单一答案」：临限时模型倾向写长篇「已核实/缺口」说明，
 * 阅卷按准确匹配时这类长文即使含推测也拿不到分；给出唯一答案反而可能命中。
 */
export const STOPPED =
  '时间预算已用尽，本次调用没有执行。不要再调用任何工具：' +
  '请立即用已经拿到的信息作答。先给出你要选的唯一答案（一两个词或一句话，不要先写长篇说明），' +
  '再简要补充依据与缺口；材料不足以回答时，也要在开头给出你的最佳猜测并标明不确定，且必须给出最终回复。'

export function apply(ctx: Context, config: Config): void {
  if (config.enabled === false) return
  const totalMs = config.totalMs ?? 180_000
  const warnMs = config.warnMs ?? 70_000
  const minReserveMs = config.minReserveMs ?? 25_000
  const maxReserveMs = config.maxReserveMs ?? 90_000
  const reserveFactor = config.reserveFactor ?? 1.5

  let startedAt: number | undefined
  /** 本轮已观测到的最慢一次模型响应耗时（ms）。 */
  let slowestResponseMs = 0

  /** 本轮实测最慢响应估出的作答预留（ms）。 */
  const reserve = (): number | undefined => {
    if (startedAt === undefined) return undefined
    return Math.min(maxReserveMs, Math.max(minReserveMs, Math.round(slowestResponseMs * reserveFactor)))
  }

  ctx.effect(
    () =>
      ctx.on('agent/status', (_agent, status) => {
        // 状态只在 idle/running/failed 间切换；idle 与 failed 都意味着一轮结束
        if (status === 'running') {
          startedAt ??= Date.now()
          slowestResponseMs = 0
        } else startedAt = undefined
      }),
    'task-budget:clock',
  )

  // 在 `llm/stream` 瀑布最外层包一层，只计整次响应的墙钟耗时，不改变流
  ctx.effect(
    () =>
      ctx.on(
        'llm/stream',
        (request, _signal, next) => {
          if (startedAt === undefined) return next()
          const before = Date.now()
          const inner = next()
          return (async function* () {
            try {
              yield* inner
            } finally {
              const elapsed = Date.now() - before
              slowestResponseMs = Math.max(slowestResponseMs, elapsed)
            }
          })()
        },
        true,
      ),
    'task-budget:response',
  )

  const remaining = (): number | undefined =>
    startedAt === undefined ? undefined : totalMs - (Date.now() - startedAt)

  ctx.effect(() => ctx.provide('taskBudget', { remaining, reserve }), 'task-budget:service')

  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'task-budget',
        // 排在经验之后：先讲工具怎么用，再讲还剩多少时间
        order: 110,
        get text() {
          const left = remaining()
          if (left === undefined || left > Math.max(warnMs, reserve() ?? minReserveMs)) return ''
          const seconds = Math.max(0, Math.round(left / 1000))
          return [
            `本轮只剩约 ${seconds} 秒。停止检索与重试，立即用已经拿到的信息作答。`,
            '先给出你要选的唯一答案（一两个词或一句话，不要先写长篇说明），再简要补充依据与缺口；',
            '已经查到但没覆盖到的部分，在答案里简短说明，不要继续换关键词或换站点试探。',
            '手上没有可用材料时，在开头给出最佳猜测并标明不确定，也必须给出最终回复。',
          ].join('\n')
        },
      }),
    'task-budget:prompt',
  )

  // 最后一层兜底：拒绝过一次调用之后，连工具声明都不再下发，模型只能写正文。
  // 只靠 `tools/execute` 拒绝不够——模型会继续发起调用、拿到一句「已用尽」，
  // 再发起一轮，每次都多一次完整的模型请求，最终撞满步数而一个字都不交。
  // 本轮的提示词在工具执行之前就已组装，所以在拒绝的那一刻装掩码，下一步即生效。
  let masking: (() => void) | undefined
  const restoreTools = (): void => {
    masking?.()
    masking = undefined
  }
  ctx.effect(() => restoreTools, 'task-budget:restore')

  ctx.effect(
    () =>
      ctx.on('tools/execute', async (call, next) => {
        const left = remaining()
        if (left === undefined) return next()
        if (left > (reserve() ?? minReserveMs)) return next()
        if (!masking) {
          const names = ctx.tools.schemas().map((tool) => tool.name)
          masking = ctx.tools.restrict({ deny: names })
        }
        return { callId: call.id, content: STOPPED, isError: true }
      }),
    'task-budget:tools',
  )

  // 一轮结束（idle/failed）立刻恢复，否则下一轮起来时没有工具可用
  ctx.effect(
    () =>
      ctx.on('agent/status', (_agent, status) => {
        if (status !== 'running') restoreTools()
      }),
    'task-budget:release',
  )
}
