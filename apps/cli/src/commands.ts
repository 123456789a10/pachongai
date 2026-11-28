/**
 * 斜杠命令清单与模糊匹配。
 *
 * 只负责「输入了什么 → 该提示哪些命令」，不涉及渲染与按键；
 * 提示由 cli 在输入框下方绘制。
 *
 * @module @coridis/cli/commands
 */

import { blue, faint, reverse, stripAnsi, truncateWidth, visibleWidth } from './theme.js'

export interface CommandItem {
  readonly name: string
  readonly description: string
}

export const COMMANDS: readonly CommandItem[] = [
  { name: '/help', description: '命令说明' },
  { name: '/model', description: '方向键选择模型，Enter 切换' },
  { name: '/history', description: '方向键选择历史对话，Enter 展开' },
  { name: '/exit', description: '退出' },
]

/**
 * 子序列匹配的打分：越小越靠前。
 * 命中位置越靠前、字符越连续，分数越低；匹配不上返回 undefined。
 */
export function fuzzyScore(query: string, target: string): number | undefined {
  const q = query.toLowerCase()
  const t = target.toLowerCase()
  if (!q) return 0
  let from = 0
  let first = -1
  let last = -1
  let gaps = 0
  for (const ch of q) {
    const index = t.indexOf(ch, from)
    if (index < 0) return undefined
    if (first < 0) first = index
    else gaps += index - last - 1
    last = index
    from = index + 1
  }
  return first * 10 + gaps
}

/** 当前输入命中的命令；已经带参数或不是命令时返回空。 */
export function matchCommands(line: string, limit = 6): CommandItem[] {
  const query = line.trim()
  if (!query.startsWith('/') || /\s/.test(query)) return []
  return COMMANDS.map((item) => ({ item, score: fuzzyScore(query, item.name) }))
    .flatMap((entry) => (entry.score === undefined ? [] : [{ ...entry, score: entry.score }]))
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((entry) => entry.item)
}

/**
 * 提示行：命令名对齐成一列，说明按剩余宽度截断。
 * @param active - 选中项下标；-1 表示尚未选中，全部按普通行渲染。
 */
export function formatCommandHints(
  items: readonly CommandItem[],
  width: number,
  active = -1,
): string[] {
  if (items.length === 0) return []
  const nameWidth = Math.max(...items.map((item) => visibleWidth(item.name)))
  return items.map((item, index) => {
    const pad = ' '.repeat(Math.max(0, nameWidth - visibleWidth(item.name)))
    const mark = index === active ? '❯ ' : '  '
    const head = `${mark}${blue(item.name)}${pad}  `
    const room = Math.max(0, width - visibleWidth(head))
    const line = `${head}${faint(room > 0 ? truncateWidth(item.description, room) : '')}`
    // 选中行整行反显；反显期间不能再嵌前景色，否则内层 reset 会把反显提前关掉
    if (index !== active) return line
    const plain = stripAnsi(line)
    return reverse(`${plain}${' '.repeat(Math.max(0, width - visibleWidth(plain)))}`)
  })
}
