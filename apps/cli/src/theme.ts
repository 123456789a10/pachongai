/**
 * 终端着色与横幅（零依赖）。
 *
 * 只在真正的 TTY 下上色；重定向到文件或管道时退化为纯文本。
 * `NO_COLOR` / `FORCE_COLOR` 按惯例支持。
 *
 * 宽度只测量一次：`process.stdout.columns` 运行中会变（resize、readline 改动），
 * 两次测量会画出长短不一的边框。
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
export const red = paint('38;5;167')
export const dim = paint('38;5;245')
export const faint = paint('38;5;242')
export const bold = paint('1')

let cachedWidth: number | undefined

/** 内容宽度：启动时测量一次并固定。 */
export function frameWidth(): number {
  if (cachedWidth === undefined) {
    // columns 在部分终端（script、某些 SSH 客户端）会报 0，必须用 || 兜底
    const columns = process.stdout.columns || 60
    cachedWidth = Math.max(24, Math.min(columns - 4, 60))
  }
  return cachedWidth
}

/**
 * 启动横幅。
 *
 * 不画图形。终端里用方块或 ASCII 拼图案，一旦字体替换某个字符就会整体走形；
 * 纯排版不会——竖条、字重、灰阶与留白就足够撑起辨识度。
 */
export function renderBanner(): string {
  const rule = faint('─'.repeat(frameWidth()))
  return [
    '',
    `  ${teal('▌')} ${bold('dsh')} ${faint('0.1')}   ${dim('插件式采集 agent')}`,
    `     ${dim('采集前先看 robots · 不做反爬对抗')}`,
    '',
    `  ${blue('/help')} ${faint('命令')}   ${blue('/model')} ${faint('切换模型')}   ${faint('Ctrl+C 取消')}   ${faint('文件可拖入')}`,
    `  ${rule}`,
    '',
  ].join('\n')
}

/** 输入框上边框。 */
export function frameTop(): string {
  return faint(`╭${'─'.repeat(frameWidth())}╮`)
}

/** 输入框下边框。 */
export function frameBottom(): string {
  return faint(`╰${'─'.repeat(frameWidth())}╯`)
}

/** 交互提示符。 */
export function promptMark(): string {
  return `${faint('│')} ${teal('❯')} `
}

/** 助手回复前缀。 */
export function replyMark(): string {
  return teal('●')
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
