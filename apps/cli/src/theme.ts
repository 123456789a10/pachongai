/**
 * 终端着色与横幅（零依赖）。
 *
 * 只在真正的 TTY 下上色：输出被重定向到文件或管道时自动退化为纯文本，
 * 免得把转义序列写进日志。`NO_COLOR` 与 `FORCE_COLOR` 都按惯例支持。
 *
 * @module @coridis/cli/theme
 */

const FORCED = Boolean(process.env['FORCE_COLOR'])
const ENABLED = !process.env['NO_COLOR'] && (Boolean(process.stdout.isTTY) || FORCED)

function paint(code: string) {
  return (text: string): string => (ENABLED ? `\u001b[${code}m${text}\u001b[0m` : text)
}

export const teal = paint('38;5;36')
export const tealLight = paint('38;5;79')
export const blue = paint('38;5;33')
export const green = paint('38;5;71')
export const amber = paint('38;5;179')
export const red = paint('38;5;167')
export const violet = paint('38;5;97')
export const dim = paint('38;5;245')
export const faint = paint('38;5;242')
export const bold = paint('1')

/** 鱼的每一行单独着色：身体青绿、眼睛浅、嘴更浅。 */
const FISH = [
  `   ${teal('╲')}`,
  `    ${teal('╲')} ${teal('▄▄▄▄▄▄▄▄▄▄▄')}`,
  `     ${teal('╲██████')}${tealLight('·')}${teal('█████')}${tealLight('▸')}`,
  `    ${teal('╱')} ${teal('▀▀▀▀▀▀▀▀▀▀▀')}`,
  `   ${teal('╱')}`,
].join('\n')

/** 启动横幅。 */
export function renderBanner(width = 56): string {
  const line = faint('─'.repeat(Math.max(20, Math.min(width, 72))))
  return [
    FISH,
    ` ${bold('dsh')} ${faint('v0.1')}  ${dim('插件式采集 agent')}`,
    ` ${blue('/help')} ${faint('帮助 · Ctrl+C 取消 · 文件可直接拖入，或用 @ 补全')}`,
    line,
    '',
  ].join('\n')
}

/** 交互提示符。 */
export function promptMark(): string {
  return `${blue('›')} `
}

/** 助手回复前缀。 */
export function replyMark(): string {
  return blue('●')
}

/** 附件提示。 */
export function attachmentNote(text: string): string {
  return `${green('[附件]')} ${dim(text)}`
}

/** 失败提示。 */
export function failureMark(message: string): string {
  return `${red('✗')} ${message}`
}
