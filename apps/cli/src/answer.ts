/**
 * 失败退场时交回哪一段正文。
 *
 * 中断前那一步常常只说了「我再去查一下」就调工具，把它当答案没有意义；
 * 取最后一次真正写了正文的回复。
 *
 * @module @coridis/cli/answer
 */

export interface MessageEvent {
  readonly type: string
  readonly data?: unknown
}

export function lastSubstantiveText(events: readonly MessageEvent[], from: number): string {
  for (let index = events.length - 1; index >= from; index -= 1) {
    const event = events[index]
    if (event?.type !== 'assistant/message') continue
    const text = ((event.data as { text?: string } | undefined)?.text ?? '').trim()
    if (text) return text
  }
  return ''
}

export interface FailureDelivery {
  /** 写 stderr 的一行说明。 */
  readonly note: string
  /** 交给调用方的 stdout 内容。 */
  readonly out: string
  readonly exitCode: number
}

/**
 * 整轮失败时给调用方什么、以什么退出码退场。
 *
 * 退出码在 `dsh prompt` 里是契约：调用方按非零码判定「没有结果」。已有正文却返回
 * 非零，能交的分会跟着丢掉，所以这种情况保持 0，只用 stderr 说明这一轮其实失败了。
 */
export function failureDelivery(error: string, partial: string | undefined): FailureDelivery {
  const text = partial?.trim()
  if (text) return { note: `[失败] ${error}（已交回本轮已生成的正文）`, out: text, exitCode: 0 }
  return { note: '', out: `[失败] ${error}`, exitCode: 1 }
}
