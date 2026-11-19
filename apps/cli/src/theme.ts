/**
 * 终端着色与横幅（零依赖）。
 *
 * 只在真正的 TTY 下上色；重定向到文件或管道时退化为纯文本。
 * `NO_COLOR` / `FORCE_COLOR` 按惯例支持。
 *
 * 不画输入框。终端里画完整方框需要在输入过程中移动光标，
 * 只要终端 resize 或输入换行就会错位；一条分隔线加一个提示符更稳。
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

/** 内容宽度：启动时测量一次并固定，保证同一会话里所有横线等长。 */
export function frameWidth(): number {
  if (cachedWidth === undefined) {
    // columns 在部分终端（script、某些 SSH 客户端）会报 0，必须用 || 兜底
    const columns = process.stdout.columns || 60
    cachedWidth = Math.max(24, Math.min(columns - 4, 60))
  }
  return cachedWidth
}

/** 一条横线。 */
export function rule(): string {
  return faint('─'.repeat(frameWidth()))
}

/** 启动横幅：只讲它是什么，不讲它不做什么。 */
export function renderBanner(): string {
  return [
    '',
    `  ${teal('▌')} ${bold('dsh')} ${faint('0.1')}   ${dim('插件式采集 agent')}`,
    '',
    `  ${blue('/help')} ${faint('命令')}   ${blue('/model')} ${faint('切换模型')}   ${faint('Ctrl+C 取消')}   ${faint('文件可拖入')}`,
    `  ${rule()}`,
    '',
  ].join('\n')
}

/** 交互提示符。 */
export function promptMark(): string {
  return `${teal('❯')} `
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

/** 提示行。 */
export function hint(text: string): string {
  return faint(`  ${text}`)
}
