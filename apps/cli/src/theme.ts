/**
 * 终端着色、宽度计算与横幅（零依赖）。
 *
 * 用「反显」（SGR 7）画色块，而不是写死背景色：反显会随终端主题翻转，
 * 深色终端上是浅底深字，浅色终端上是深底浅字，两边都不会糊。
 *
 * @module @coridis/cli/theme
 */

const FORCED = Boolean(process.env['FORCE_COLOR'])
const ENABLED = !process.env['NO_COLOR'] && (Boolean(process.stdout.isTTY) || FORCED)

function paint(code: string) {
  return (text: string): string => (ENABLED ? `\u001b[${code}m${text}\u001b[0m` : text)
}

export const teal = paint('38;5;36')
export const blue = paint('38;5;33')
export const green = paint('38;5;71')
export const red = paint('38;5;167')
export const dim = paint('38;5;245')
export const faint = paint('38;5;242')
export const bold = paint('1')
/** 反显：切换前景/背景，随终端主题自适应。 */
export const reverse = paint('7')

let cachedWidth: number | undefined
let cachedReplyWidth: number | undefined

/** 横幅宽度：启动时测量一次并固定。 */
export function frameWidth(): number {
  if (cachedWidth === undefined) {
    // columns 在部分终端（script、某些 SSH 客户端）会报 0，必须用 || 兜底
    const columns = process.stdout.columns || 60
    cachedWidth = Math.max(24, Math.min(columns - 2, 72))
  }
  return cachedWidth
}

/** 对话区宽度：比横幅宽，长回答与表格有更多空间。 */
export function replyWidth(): number {
  if (cachedReplyWidth === undefined) {
    const columns = process.stdout.columns || 80
    cachedReplyWidth = Math.max(40, Math.min(columns - 2, 110))
  }
  return cachedReplyWidth
}

/** 单个码点的显示宽度：CJK 与全角标点占两列。 */
function charWidth(code: number): number {
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  ) {
    return 2
  }
  return 1
}

/** 字符串在终端里占几列。 */
export function displayWidth(text: string): number {
  let total = 0
  for (const char of text) total += charWidth(char.codePointAt(0) ?? 0)
  return total
}

/** 补空格到指定列宽；超宽则按列截断（不会把汉字切一半）。 */
export function padToWidth(text: string, width: number): string {
  let out = ''
  let used = 0
  for (const char of text) {
    const w = charWidth(char.codePointAt(0) ?? 0)
    if (used + w > width) return `${out}…`
    out += char
    used += w
  }
  return out + ' '.repeat(Math.max(0, width - used))
}

/**
 * 满宽反白色块，用于用户消息。
 *
 * 反显只覆盖真正打印出来的字符，所以必须补齐到整宽，否则色块是断的。
 */
export function band(text: string): string {
  const width = frameWidth()
  const inner = padToWidth(`› ${text}`, width - 1)
  return reverse(` ${inner}`)
}

/** 一条横线。 */
export function rule(): string {
  return faint('─'.repeat(frameWidth()))
}

/** 启动横幅。 */
export function renderBanner(status: string): string {
  return [
    '',
    `  ${teal('▌')} ${bold('dsh')} ${faint('0.1')}   ${dim('插件式采集 agent')}`,
    `  ${faint('─'.repeat(Math.max(0, replyWidth() - 2)))}`,
    `  ${dim(status)}`,
    `  ${faint('/help 命令 · /model 切换 · /history 历史')}`,
    `  ${faint('/trace 轨迹 · Ctrl+C 取消 · 文件可拖入')}`,
    '',
  ].join('\n')
}

/** 输入区顶部边框。 */
export function inputOpen(): string {
  return teal('─'.repeat(replyWidth()))
}

/** 输入区底部边框。 */
export function inputClose(): string {
  return teal('─'.repeat(replyWidth()))
}

/** 终端是否支持光标控制；输入区要预留一行给 readline。 */
export function interactiveFrame(): boolean {
  return Boolean(process.stdout.isTTY)
}

/** 输入提示符：一个反显的小方块，表示「在这里输入」。 */
export function promptMark(): string {
  return `${reverse(' › ')} `
}

/** 助手回复前缀。 */
export function replyMark(): string {
  return teal('●')
}

/** 一轮结束的标记。 */
export function turnEnd(): string {
  return faint('本轮完成')
}

/** 附件提示。 */
export function attachmentNote(text: string): string {
  return `${green('[附件]')} ${dim(text)}`
}

/** 失败提示。 */
export function failureMark(message: string): string {
  return `${red('✗')} ${message}`
}

/** 提示行。 */
export function hint(text: string): string {
  return faint(`  ${text}`)
}

/** 清空当前行并把光标移回行首，用于把回显的输入换成色块。 */
export function clearLine(): string {
  return ENABLED ? '\r\u001b[2K' : ''
}

const ANSI = /\u001b\[[0-9;]*m/gu

/** 去掉 ANSI 转义，只用于测量可见宽度。 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI, '')
}

const ANSI_TOKEN = /\u001b\[[0-9;]*m|./gu

/** 按显示宽度换行；ANSI 转义按零宽处理，优先在空格处断开。 */
export function wrapText(text: string, width: number): string[] {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    if (paragraph.length === 0) {
      lines.push('')
      continue
    }

    let current = ''
    let used = 0
    let breakAt = -1
    let active = ''
    const flush = (line: string): string => active.length > 0 ? `${line}\u001b[0m` : line

    for (const token of paragraph.match(ANSI_TOKEN) ?? []) {
      if (token.startsWith('\u001b[')) {
        active = token === '\u001b[0m' ? '' : `${active}${token}`
        current += token
        continue
      }
      const size = charWidth(token.codePointAt(0) ?? 0)
      if (used + size > width) {
        if (breakAt > 0) {
          lines.push(flush(current.slice(0, breakAt).trimEnd()))
          current = `${active}${current.slice(breakAt)}`
          used = displayWidth(stripAnsi(current))
        } else {
          lines.push(flush(current))
          current = active
          used = 0
        }
        breakAt = -1
      }
      current += token
      used += size
      if (token === ' ') breakAt = current.length
    }
    lines.push(flush(current))
  }
  return lines
}

/** 按显示宽度截断并补省略号；用于不经过边框的单行输出。 */
export function truncateWidth(text: string, width: number): string {
  if (width <= 0) return ''
  if (displayWidth(text) <= width) return text
  let out = ''
  let used = 0
  for (const char of text) {
    const size = charWidth(char.codePointAt(0) ?? 0)
    if (used + size > width - 1) break
    out += char
    used += size
  }
  return `${out}…`
}

/** 补空格到指定显示宽度；超出时截断并加省略号。 */
function padVisible(text: string, width: number): string {
  const visible = displayWidth(stripAnsi(text))
  if (visible <= width) return text + ' '.repeat(width - visible)
  return `${padToWidth(stripAnsi(text), width - 1)}`
}

/**
 * 静态输出边框。只包内容，不包输入行，因此不需要光标定位。
 * @param title - 左上角标题。
 * @param lines - 正文行；过长时按显示宽度自动换行。
 * @param width - 边框总宽度，默认横幅宽度。
 */
export function box(title: string, lines: readonly string[], width = frameWidth()): string {
  const inner = width - 4
  const label = ` ${title} `
  const fill = Math.max(0, width - 3 - displayWidth(stripAnsi(label)))
  const top = `${faint('╭─')}${bold(label)}${faint('─'.repeat(fill))}${faint('╮')}`

  const body = lines.flatMap((line) =>
    wrapText(line, inner).map((part) => `${faint('│')} ${padVisible(truncateWidth(part, inner), inner)} ${faint('│')}`),
  )
  const bottom = faint(`╰${'─'.repeat(Math.max(0, width - 2))}╯`)
  return [top, ...body, bottom].join('\n')
}
