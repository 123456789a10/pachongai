/**
 * 终端着色、宽度计算与静态边框（零依赖）。
 *
 * 版心统一：横幅、工具、回复与输入区共用一列宽度，视觉上是一条竖直的轴线。
 * 输入侧只用上下两条青绿横线，与卡片边框用颜色区分。
 * 宽度每次渲染时按当前终端列数计算，缩放后新输出立即适配。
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
/** 正文说明、次要信息。 */
export const dim = paint('38;5;250')
/** 边框、提示、摘要。 */
export const faint = paint('38;5;244')
/** 静态卡片的边框：与输入区的青绿区分开。 */
export const frame = paint('38;5;110')
/** 加粗。 */
export const bold = paint('1')
/** 反显：切换前景/背景，随终端主题自适应。 */
export const reverse = paint('7')

/** 版心宽度：所有卡片共用，每次渲染按当前终端列数计算。 */
export function replyWidth(): number {
  // columns 在部分终端（script、某些 SSH 客户端）会报 0，必须用 || 兜底
  const columns = process.stdout.columns || 100
  return Math.max(24, Math.min(columns - 2, 160))
}

/**
 * 输入区横线宽度：与版心同宽。
 *
 * 输入区若铺满终端，宽屏下会比卡片长出几十列，右边缘对不齐；共用一条轴线
 * 之后，上方横幅、中间卡片与下方输入框的左右边缘落在同一列上。
 */
export function inputWidth(): number {
  return replyWidth()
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

const ANSI = /\u001b\[[0-9;]*m/gu

/** 去掉 ANSI 转义，只用于测量可见宽度。 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI, '')
}

/** 可见宽度。 */
export function visibleWidth(text: string): number {
  return displayWidth(stripAnsi(text))
}

/** 启动横幅。 */
export interface BannerInfo {
  readonly session: string
  readonly model: string
  readonly cwd: string
}

/**
 * 版心内的内容行；宽度不足时按可见宽度截断，超长参数不会顶破右边框。
 * @param content - 可以带 ANSI 转义。
 */
export function boxLine(content: string, width = replyWidth()): string {
  const inner = width - 4
  const body = visibleWidth(content) > inner ? truncateWidth(content, inner) : content
  return `${frame('│')} ${body}${' '.repeat(Math.max(0, inner - visibleWidth(body)))} ${frame('│')}`
}

/**
 * 顶部边框，标题靠左、附注靠右。
 * @param title - 已上色的标题，函数不再包 bold，避免嵌套转义互相抵消。
 * @param aside - 右侧附注；放不下时整段丢弃。
 */
export function boxTop(title: string, width = replyWidth(), aside = ''): string {
  const label = ` ${title} `
  const labelWidth = visibleWidth(label)
  const asideLabel = aside ? ` ${aside} ` : ''
  const asideWidth = aside ? visibleWidth(asideLabel) + 1 : 0
  const fill = width - 2 - labelWidth - asideWidth - 1
  if (fill < 1 && aside) return boxTop(title, width)
  return [
    frame('╭─'),
    label,
    frame('─'.repeat(Math.max(0, fill))),
    aside ? `${faint(asideLabel)}${frame('─')}` : '',
    frame('╮'),
  ].join('')
}

/**
 * 底部边框，可在右下角带一段附注。
 * @param note - 纯文本附注，例如折叠摘要。
 */
export function boxBottom(note = '', width = replyWidth()): string {
  const text = note ? truncateWidth(note, Math.max(0, width - 8)) : ''
  if (!text) return frame(`╰${'─'.repeat(Math.max(0, width - 2))}╯`)
  const label = ` ${text} `
  const fill = Math.max(0, width - visibleWidth(label) - 3)
  return `${frame('╰')}${frame('─'.repeat(fill))}${faint(label)}${frame('─╯')}`
}

/**
 * 静态输出边框。
 * @param title - 已上色的标题。
 * @param lines - 正文行；过长时按显示宽度自动换行。
 * @param width - 边框总宽度。
 * @param aside - 右上角附注。
 * @param note - 右下角附注，例如折叠摘要与 token 用量。
 */
export function box(
  title: string,
  lines: readonly string[],
  width = replyWidth(),
  aside = '',
  note = '',
): string {
  const inner = width - 4
  const body = lines.flatMap((line) => wrapText(line, inner).map((part) => boxLine(part, width)))
  return [boxTop(title, width, aside), ...body, boxBottom(note, width)].join('\n')
}

/** 启动横幅：一张卡片，词标在标题栏，会话信息在正文。 */
export function renderBanner(info: BannerInfo): string {
  const width = replyWidth()
  const row = (label: string, value: string): string => `${dim(label)}  ${value}`
  return [
    boxTop(`${teal('▌')} ${bold('dsh 0.1')}`, width, '插件式采集 agent'),
    boxLine('', width),
    boxLine(row('会话', info.session), width),
    boxLine(row('模型', info.model), width),
    boxLine(row('目录', truncateWidth(info.cwd, Math.max(8, width - 12))), width),
    boxLine('', width),
    boxLine(
      `${blue('/help')} 命令   ${blue('/model')} 切换   ${blue('/history')} 历史   ${faint('Shift+Tab')} 轨迹`,
      width,
    ),
    boxLine(faint('Ctrl+C 取消 · 文件可直接拖入 · @ 补全路径'), width),
    boxBottom('', width),
  ].join('\n')
}

/** 输入区顶部边框：与版心同宽。 */
export function inputOpen(): string {
  return teal('─'.repeat(inputWidth()))
}

/** 输入区底部边框：与版心同宽。 */
export function inputClose(): string {
  return teal('─'.repeat(inputWidth()))
}

/**
 * 提交后保留输入框：回车后光标停在底边框，换一行直接开始回复。
 * 空输入没有内容可留，直接清掉整块。
 */
export function inputCollapse(text: string): string {
  if (text.trim()) return '\n'
  // 空白输入也要按真实行数回退，避免长串空格只清掉一行；
  // readline 按终端宽度折行，这里跟它一致，不用版心宽度
  const columns = Math.max(1, process.stdout.columns || inputWidth())
  const rows = Math.max(1, Math.ceil((visibleWidth(promptMark()) + displayWidth(text)) / columns))
  return `\r\u001b[${rows + 1}A\r\u001b[J`
}

/** 终端是否支持光标控制；输入区要预留一行给 readline。 */
export function interactiveFrame(): boolean {
  return Boolean(process.stdout.isTTY)
}

/** 输入提示符：一个主色箭头，和回复里的 `✻` 区分开。 */
export function promptMark(): string {
  return `${teal(bold('›'))} `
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

/**
 * 图片卡：终端里把附件画成色块，宽度按版心收。
 *
 * 半格渲染的每个字符占一列、两像素高；卡片留左右边框各一列与一格内边距，
 * 可用列数是 `版心 - 4`。
 */
export function imageCard(title: string, lines: readonly string[], aside = '', width = replyWidth()): string {
  return [
    boxTop(`${teal('▨')} ${bold(title)}`, width, aside),
    ...lines.map((line) => boxLine(line, width)),
    boxBottom('', width),
  ].join('\n')
}

/** 图片卡里色块可用的列数。 */
export function imageInnerWidth(width = replyWidth()): number {
  return Math.max(8, width - 4)
}

/** 失败提示。 */
export function failureMark(message: string): string {
  return `${red('✗')} ${message}`
}

/** 提示行。 */
export function hint(text: string): string {
  return faint(`  ${text}`)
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
        // 只有一个空格可断时（例如「工具名 + 一长串 JSON 参数」），在空格处断开
        // 会把第一行留空一半。当前行已占满半数宽度才尊重空格断点，否则硬折填满。
        const spaced = breakAt > 0 && displayWidth(stripAnsi(current.slice(0, breakAt))) >= width / 2
        if (spaced) {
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

/** 按显示宽度截断并补省略号；ANSI 转义不占宽度，截断后补 reset。 */
export function truncateWidth(text: string, width: number): string {
  if (width <= 0) return ''
  if (visibleWidth(text) <= width) return text
  let out = ''
  let used = 0
  for (const token of text.match(ANSI_TOKEN) ?? []) {
    if (token.startsWith('\u001b[')) {
      out += token
      continue
    }
    const size = charWidth(token.codePointAt(0) ?? 0)
    if (used + size > width - 1) return `${out}\u001b[0m…`
    out += token
    used += size
  }
  return `${out}\u001b[0m…`
}
