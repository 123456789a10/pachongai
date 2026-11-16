/**
 * 终端着色与横幅（零依赖）。
 *
 * 只在真正的 TTY 下上色：输出被重定向到文件或管道时自动退化为纯文本。
 * `NO_COLOR` 与 `FORCE_COLOR` 都按惯例支持。
 *
 * 宽度只测量一次。原因是 `process.stdout.columns` 在运行中可能变化
 * （终端 resize、readline 临时改动），两次测量会画出长短不一的边框。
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

let cachedWidth: number | undefined

/** 内容宽度：启动时测量一次并固定，保证同一次会话里所有边框等宽。 */
export function frameWidth(): number {
  if (cachedWidth === undefined) {
    const columns = process.stdout.columns ?? 60
    cachedWidth = Math.max(24, Math.min(columns - 4, 60))
  }
  return cachedWidth
}

/**
 * 一条鱼。
 *
 * 全部用 ASCII：`<` 尾鳍、`o` 眼睛、`)` 身体、`><` 嘴。
 * 不用 `°` 与 `█`——它们在中文终端里常被渲染成双宽或糊成色块。
 */
function fish(): string {
  return `${teal('<')}${tealLight('o')}${teal(')))')}${tealLight('><')}`
}

/** 启动横幅。 */
export function renderBanner(): string {
  const rule = faint('─'.repeat(frameWidth()))
  return [
    '',
    `  ${fish()}  ${bold('dsh')} ${faint('0.1')}   ${dim('插件式采集 agent')}`,
    `  ${dim('采集前先看 robots，不做反爬对抗')}`,
    '',
    `  ${blue('/help')} ${faint('命令')} · ${blue('/model')} ${faint('切换模型')} · ${faint('Ctrl+C 取消')} · ${faint('文件可拖入')}`,
    rule,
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
