/**
 * 轻量 Markdown 渲染：只处理模型回答里常见的标题、列表、强调、链接、代码与表格。
 *
 * 输出仍是终端行，换行与边框交给 theme；不引入第三方渲染器。
 *
 * @module @coridis/cli/markdown
 */

import { bold, dim, displayWidth, faint, stripAnsi, teal } from './theme.js'

const TABLE_SEPARATOR = /^\s*\|?[\s:|-]+\|[\s:|-]*$/u

function inline(text: string): string {
  const codes: string[] = []
  let out = text.replace(/`([^`]+)`/gu, (_, code: string) => {
    codes.push(code)
    return `\u0000${codes.length - 1}\u0000`
  })

  // 图片语法在终端里画不出来，退成「[图] 说明 + 地址」：至少能看出这里本该有图，
  // 并保留可点/可复制的 URL，不至于像链接那样只剩文字
  out = out.replace(/!\[([^\]]*)\]\(([^)]+)\)/gu, (_, alt: string, url: string) =>
    `${faint('[图]')} ${alt || url}${alt ? ` ${dim(url)}` : ''}`)
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/gu, (_, label: string, url: string) =>
    label === url ? label : `${label} ${dim(`(${url})`)}`)
  out = out.replace(/\*\*([^*]+)\*\*/gu, (_, text: string) => bold(text))
  out = out.replace(/__([^_]+)__/gu, (_, text: string) => bold(text))
  out = out.replace(/~~([^~]+)~~/gu, (_, text: string) => dim(text))
  out = out.replace(/(?<!\*)\*([^*]+)\*(?!\*)/gu, (_, text: string) => dim(text))
  out = out.replace(/(?<!_)_([^_]+)_(?!_)/gu, (_, text: string) => dim(text))
  out = out.replace(/\u0000(\d+)\u0000/gu, (_, index: string) => teal(codes[Number(index)] ?? ''))
  return out
}

/** 去掉内联标记，用于表格列宽与表头。 */
export function plainInline(text: string): string {
  // `~` 不剥：`17~24` 这类区间是正文内容，不是标记
  return stripAnsi(inline(text)).replace(/[*_`]/gu, '').trim()
}

function splitRow(line: string): string[] {
  return line.trim().replace(/^\||\|$/gu, '').split('|').map((cell) => cell.trim())
}

function isTableStart(lines: readonly string[], index: number): boolean {
  const line = lines[index]?.trim() ?? ''
  const next = lines[index + 1]?.trim() ?? ''
  return line.startsWith('|') && next.startsWith('|') && TABLE_SEPARATOR.test(next)
}

interface Table {
  readonly header: readonly string[]
  readonly rows: readonly (readonly string[])[]
}

function parseTable(lines: readonly string[], start: number): { table: Table; next: number } {
  const rows: string[][] = []
  let index = start
  while (index < lines.length && lines[index]!.trim().startsWith('|')) {
    rows.push(splitRow(lines[index]!))
    index += 1
  }
  return { table: { header: rows[0] ?? [], rows: rows.slice(2) }, next: index }
}

/** 表格优先按列对齐；列多或内容超宽时改为逐行卡片，避免横向溢出。 */
function renderTable(table: Table, width: number): string[] {
  const { header, rows } = table
  if (header.length === 0) return []

  const plainHeader = header.map(plainInline)
  const plainRows = rows.map((row) => header.map((_, column) => plainInline(row[column] ?? '')))
  const widths = header.map((_, column) =>
    Math.max(
      displayWidth(plainHeader[column] ?? ''),
      ...plainRows.map((row) => displayWidth(row[column] ?? '')),
    ))
  const total = widths.reduce((sum, size) => sum + size, 0) + Math.max(0, widths.length - 1) * 2

  if (widths.length <= 3 && total <= width) {
    const pad = (text: string, size: number) => text + ' '.repeat(Math.max(0, size - displayWidth(text)))
    const line = (cells: readonly string[]) =>
      cells.map((cell, column) => pad(cell, widths[column]!)).join('  ').trimEnd()
    return [
      bold(line(plainHeader)),
      faint(widths.map((size) => '─'.repeat(size)).join('  ')),
      ...rows.map((row) => line(header.map((_, column) => plainInline(row[column] ?? '')))),
    ]
  }

  const cards: string[] = []
  rows.forEach((row, index) => {
    if (index > 0) cards.push('')
    const title = inline(row[0] ?? '')
    if (title) cards.push(`${teal('•')} ${bold(title)}`)
    for (let column = 1; column < header.length; column += 1) {
      const value = inline(row[column] ?? '')
      if (!value) continue
      cards.push(`  ${faint(plainInline(header[column] ?? ''))}：${value}`)
    }
  })
  return cards
}

/** 把一段 Markdown 渲染成终端行；`width` 用于表格布局与分隔线。 */
export function renderMarkdown(text: string, width: number): string[] {
  const lines = text.replace(/\r\n/gu, '\n').split('\n')
  const out: string[] = []
  let inCode = false

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? ''
    const trimmed = raw.trim()

    if (/^```/u.test(trimmed)) {
      inCode = !inCode
      continue
    }
    if (inCode) {
      out.push(`${faint('│')} ${raw}`)
      continue
    }
    if (isTableStart(lines, index)) {
      const { table, next } = parseTable(lines, index)
      out.push(...renderTable(table, width))
      index = next - 1
      continue
    }
    if (trimmed.length === 0) {
      out.push('')
      continue
    }

    const heading = /^(#{1,6})\s+(.*)$/u.exec(trimmed)
    if (heading) {
      out.push(bold(inline(heading[2] ?? '')))
      continue
    }
    if (/^\s*([-*_])\1{2,}\s*$/u.test(trimmed)) {
      out.push(faint('─'.repeat(Math.max(1, width))))
      continue
    }
    const quote = /^>\s?(.*)$/u.exec(trimmed)
    if (quote) {
      out.push(`${faint('▎')} ${inline(quote[1] ?? '')}`)
      continue
    }
    const list = /^(\s*)[-*+]\s+(.*)$/u.exec(raw)
    if (list) {
      out.push(`${list[1] ?? ''}${teal('•')} ${inline(list[2] ?? '')}`)
      continue
    }
    out.push(inline(raw))
  }

  return out
}
