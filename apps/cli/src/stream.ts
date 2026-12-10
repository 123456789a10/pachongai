/**
 * 流式回复卡：文本增量边到边落纸，不用等整轮结束。
 *
 * 只打印「已经能确定」的行：末尾未结束的一行先留着，尾部一串以 `|` 开头的行
 * 可能还在长成表格，也等到它收尾再画。这样每行只打印一次，不会因为结构变化
 * 回退重画，静态边框也就不需要光标控制。
 *
 * 一轮里模型可能先说一段、再调工具、再接着说。`break()` 在工具卡插进来之前
 * 收束当前这张，下一次 `push()` 自然另起一张。
 *
 * @module @coridis/cli/stream
 */

import { renderMarkdown } from './markdown.js'
import { bold, boxBottom, boxLine, boxTop, replyWidth, teal, wrapText } from './theme.js'

/**
 * 可以确定渲染结果的正文。
 *
 * 末尾没有换行的那行还在增长，先留着；但整段以换行结尾时，最后一行已经完整。
 * 尾部一串以 `|` 开头的行可能还在长成表格，等它收尾再画，否则表格会先按普通
 * 文本画一遍。
 */
export function settledText(text: string): string {
  const parts = text.replace(/\r\n/gu, '\n').split('\n')
  if (!text.endsWith('\n')) parts.pop()
  let end = parts.length
  while (end > 0 && parts[end - 1]!.trim().startsWith('|')) end -= 1
  return parts.slice(0, end).join('\n').replace(/\s+$/u, '')
}

export class ReplyStream {
  private text = ''
  private painted = 0
  private open = false
  private last = ''

  /** @param aside - 右上角附注，每张卡开卡时求值。 */
  constructor(private readonly aside: () => string) {}

  /** 最近一张已收口的卡画了哪些正文；调用方据此避免重复渲染同一段回复。 */
  get lastPainted(): string {
    return this.last
  }

  /** 追加一段增量；第一段增量画出卡片顶边。 */
  push(chunk: string): void {
    if (!chunk) return
    if (!this.open) {
      this.open = true
      console.log(boxTop(`${teal('✻')} ${bold('回复')}`, replyWidth(), this.aside()))
    }
    this.text += chunk
    this.paint(settledText(this.text))
  }

  /** 收束当前这张卡；返回 false 表示没有开卡。 */
  break(): boolean {
    if (!this.open) return false
    this.paint(this.text.replace(/\s+$/u, ''))
    this.last = this.text.replace(/\s+$/u, '')
    console.log(boxBottom('', replyWidth()))
    this.open = false
    this.text = ''
    this.painted = 0
    return true
  }

  /** 收束整轮最后一张卡；返回 false 表示本轮没有任何流式正文。 */
  close(note = ''): boolean {
    if (!this.open) return false
    // 模型常在结尾补一个换行；照抄会在卡片里多出一行空白
    this.paint(this.text.replace(/\s+$/u, ''))
    this.last = this.text.replace(/\s+$/u, '')
    console.log(boxBottom(note, replyWidth()))
    this.open = false
    return true
  }

  private paint(text: string): void {
    // 还没攒出完整一行的增量不占渲染位，否则下一行会被提前消费成空白
    if (text.length === 0) return
    const width = replyWidth()
    const inner = width - 4
    const screen = renderMarkdown(text, inner).flatMap((line) => wrapText(line, inner))
    for (const line of screen.slice(this.painted)) console.log(boxLine(line, width))
    this.painted = Math.max(this.painted, screen.length)
  }
}
