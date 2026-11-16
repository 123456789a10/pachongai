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

/**
 * 一条鱼。
 *
 * 用纯 ASCII 与 `°` 拼成：`<` 是尾鳍、`°` 是眼睛、`)` 是身体、`><` 是嘴。
 * 不用 `█` 实心方块——那样在终端里会糊成一块绿色长方形。
 */
const FISH = `${teal('<')}${tealLight('°')}${teal(')))')}${tealLight('><')}`

/** 启动横幅。 */
export function renderBanner(width = 52): string {
  const rule = faint('─'.repeat(Math.max(20, Math.min(width, 72))))
  return [
    '',
    `   ${FISH}   ${bold('dsh')} ${faint('v0.1')}`,
    `   ${dim('插件式采集 agent · 采集前先看 robots')}`,
    '',
    ` ${blue('/help')} ${faint('命令 · /model 切换模型 · Ctrl+C 取消 · 文件可拖入')}`,
    rule,
    '',
  ].join('\n')
}

/** 宽度：终端列数，上限 60，留出边距。 */
export function frameWidth(): number {
  const columns = process.stdout.columns ?? 60
  return Math.max(24, Math.min(columns - 4, 60))
}

/** 输入框上边框。 */
export function frameTop(): string {
  return faint(`╭${'─'.repeat(frameWidth())}╮`)
}

/** 输入框下边框。 */
export function frameBottom(): string {
  return faint(`╰${'─'.repeat(frameWidth())}╯`)
}

/** 交互提示符（位于边框内）。 */
export function promptMark(): string {
  return `${faint('│')} ${blue('›')} `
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

/** 斜杠命令的提示行。 */
export function hint(text: string): string {
  return faint(`  ${text}`)
}
