/**
 * 终端选择菜单：方向键移动、回车确认、Esc 取消。
 *
 * 菜单只负责按键与重绘，选项内容由调用方提供；非 TTY 返回 undefined，
 * 由调用方退回静态列表。
 *
 * @module @coridis/cli/select
 */

import { emitKeypressEvents } from 'node:readline'
import {
  bold,
  boxBottom,
  boxLine,
  boxTop,
  faint,
  frame,
  hint,
  replyWidth,
  reverse,
  truncateWidth,
  visibleWidth,
} from './theme.js'

export interface SelectItem<T> {
  readonly label: string
  readonly value: T
  /** 右侧附注，例如「当前」「缺凭据」或折叠摘要。 */
  readonly note?: string
}

export interface SelectOptions<T> {
  readonly title: string
  readonly items: readonly SelectItem<T>[]
  readonly initialIndex?: number
  /** 一次最多显示的选项数；超出时用上下键滚动。 */
  readonly maxVisible?: number
  readonly width?: number
  /** 终端可用的总行数；默认取 process.stdout.rows，用于限制菜单高度。 */
  readonly rows?: number
}

/**
 * 菜单最多显示的选项数。
 *
 * 菜单一旦比终端高，每帧重绘都会把上一帧顶进回滚区，`\u001b[NA` 退不回去，
 * 屏幕上就叠出多层菜单。这里按终端行数留出边距，让菜单始终整屏可见。
 */
export function menuCapacity(rows: number | undefined): number {
  const height = rows && rows > 0 ? rows : 24
  // 上下边框 + 操作提示 + 留白，至少保留 1 项
  return Math.max(1, height - 8)
}

/** 把任意索引夹到有效范围。 */
export function clampSelection(index: number, length: number): number {
  if (length <= 0) return -1
  return Math.min(Math.max(0, index), length - 1)
}

/** 初始选中项：越界时夹紧，非法值回到第一项。 */
export function initialSelection(length: number, index?: number): number {
  if (length <= 0) return -1
  if (index === undefined || !Number.isFinite(index)) return 0
  return clampSelection(Math.trunc(index), length)
}

/** 循环移动选中项。 */
export function moveSelection(index: number, delta: number, length: number): number {
  if (length <= 0) return -1
  return ((index + delta) % length + length) % length
}

/** 可见窗口，保证选中项在窗口内。 */
export function menuWindow(length: number, selected: number, maxVisible: number): { start: number; end: number } {
  const size = Math.max(1, Math.min(maxVisible, length))
  const start = Math.max(0, Math.min(selected - Math.floor(size / 2), length - size))
  return { start, end: start + size }
}

function itemText<T>(item: SelectItem<T>, index: number, selected: number, inner: number): string {
  const prefix = index === selected ? '❯ ' : '  '
  const note = item.note ?? ''
  const room = Math.max(0, inner - visibleWidth(prefix) - (note ? visibleWidth(note) + 2 : 0))
  const label = visibleWidth(item.label) > room ? truncateWidth(item.label, room) : item.label
  const left = `${prefix}${label}`
  if (!note) return left
  const gap = Math.max(1, inner - visibleWidth(left) - visibleWidth(note))
  return `${left}${' '.repeat(gap)}${note}`
}

function selectedLine(content: string, width: number): string {
  const inner = width - 4
  const body = visibleWidth(content) > inner ? truncateWidth(content, inner) : content
  const padded = body + ' '.repeat(Math.max(0, inner - visibleWidth(body)))
  return `${frame('│')} ${reverse(padded)} ${frame('│')}`
}

/** 纯渲染：返回菜单占用的所有行，最后一行是操作提示。 */
export function menuLines<T>(options: SelectOptions<T>, selectedIndex: number): string[] {
  const width = options.width ?? replyWidth()
  const inner = width - 4
  const length = options.items.length
  const lines: string[] = [boxTop(bold(options.title), width, '↑↓ 选择 · Enter 确认')]

  if (length === 0) {
    lines.push(boxLine(faint('（没有可选项）'), width), boxBottom('', width))
    return lines
  }

  const selected = clampSelection(selectedIndex, length)
  const visible = Math.min(options.maxVisible ?? 10, menuCapacity(options.rows ?? process.stdout.rows))
  const { start, end } = menuWindow(length, selected, visible)
  for (let index = start; index < end; index += 1) {
    const content = itemText(options.items[index]!, index, selected, inner)
    lines.push(index === selected ? selectedLine(content, width) : boxLine(content, width))
  }
  if (start > 0 || end < length) {
    lines.push(boxLine(faint(`… 共 ${length} 项，当前 ${selected + 1}/${length}`), width))
  }
  lines.push(boxBottom('', width), hint('↑/↓ 选择 · Enter 确认 · Esc 取消'))
  return lines
}

type KeyInfo = {
  readonly name?: string
  readonly ctrl?: boolean
  readonly meta?: boolean
}

/**
 * 打开菜单并等待选择。取消、无选项或非 TTY 都返回 undefined。
 * 调用方若持有 readline，应先 close，返回后再重建，避免按键被两处消费。
 */
export async function selectMenu<T>(options: SelectOptions<T>): Promise<T | undefined> {
  if (options.items.length === 0) return undefined
  if (!process.stdin.isTTY || !process.stdout.isTTY) return undefined

  const stdin = process.stdin
  const wasRaw = stdin.isRaw
  let selected = initialSelection(options.items.length, options.initialIndex)
  /** 已画出的行数；清屏按它回退，菜单变高或变矮都不会留下残影。 */
  let drawn = 0

  const lines_ = (): string[] => menuLines(options, selected)
  const draw = (): void => {
    const lines = lines_()
    process.stdout.write(`${lines.join('\n')}\n`)
    drawn = lines.length
  }
  // 画完最后一帧后光标停在菜单下一行的行首，回退 `drawn` 行即到达菜单首行，
  // 再清除到屏幕末尾。菜单不高于终端时这一帧始终在可视区内。
  const clear = (): void => {
    if (drawn === 0) return
    process.stdout.write(`\r\u001b[${drawn}A\r\u001b[J`)
    drawn = 0
  }

  emitKeypressEvents(stdin)
  stdin.setRawMode(true)
  stdin.resume()
  process.stdout.write('\u001b[?25l')
  draw()

  return await new Promise<T | undefined>((resolve) => {
    let done = false
    const finish = (value: T | undefined): void => {
      if (done) return
      done = true
      stdin.off('keypress', onKey)
      clear()
      process.stdout.write('\u001b[?25h')
      stdin.setRawMode(Boolean(wasRaw))
      stdin.pause()
      resolve(value)
    }

    const update = (next: number): void => {
      if (next === selected) return
      selected = next
      clear()
      draw()
    }

    const onKey = (str: string, key: KeyInfo = {}): void => {
      if (key.name === 'up' || (!key.ctrl && !key.meta && str === 'k')) {
        update(moveSelection(selected, -1, options.items.length))
        return
      }
      if (key.name === 'down' || (!key.ctrl && !key.meta && str === 'j')) {
        update(moveSelection(selected, 1, options.items.length))
        return
      }
      if (key.name === 'home') {
        update(0)
        return
      }
      if (key.name === 'end') {
        update(options.items.length - 1)
        return
      }
      if (key.name === 'pageup') {
        update(moveSelection(selected, -(options.maxVisible ?? 10), options.items.length))
        return
      }
      if (key.name === 'pagedown') {
        update(moveSelection(selected, options.maxVisible ?? 10, options.items.length))
        return
      }
      if (key.name === 'return' || key.name === 'enter' || str === '\r' || str === '\n') {
        finish(options.items[clampSelection(selected, options.items.length)]!.value)
        return
      }
      if (key.name === 'escape' || (key.ctrl && key.name === 'c') || str === '\u0003') {
        finish(undefined)
        return
      }
      if (str && /^[1-9]$/.test(str)) {
        const index = Number(str) - 1
        if (index < options.items.length) update(index)
      }
    }

    stdin.on('keypress', onKey)
  })
}
