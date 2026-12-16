/**
 * 渲染后的 HTML 转 Markdown，供本机 Firecrawl runner 返回 `data.markdown`。
 *
 * 只做结构化的文本转换：标题、段落、链接、列表、引用、代码块、表格。
 * 不依赖页面脚本，也不改写链接地址；噪声节点与（可选）站点框架节点直接移除。
 *
 * @module @coridis/firecrawl-runner/markdown
 */

import { load } from 'cheerio'

const NOISE = 'script,style,noscript,svg,iframe,canvas,template'

/** `onlyMainContent` 时移除的站点框架节点。 */
const BOILERPLATE = 'header,footer,nav,aside,[role=banner],[role=navigation],[role=contentinfo],[role=complementary]'

const BLOCK = new Set([
  'address',
  'article',
  'details',
  'div',
  'dl',
  'fieldset',
  'figcaption',
  'figure',
  'form',
  'main',
  'section',
  'summary',
])

interface DomNode {
  type?: string
  tagName?: string
  attribs?: Record<string, string>
  children?: DomNode[]
  data?: string
}

export interface MarkdownOptions {
  /** 去掉导航、页眉、页脚等站点框架，只保留正文区。 */
  readonly onlyMainContent?: boolean
}

function textNode(node: DomNode): string {
  return (node.data ?? '').replace(/\s+/g, ' ')
}

function rawText(node: DomNode): string {
  if (node.type === 'text') return node.data ?? ''
  return (node.children ?? []).map(rawText).join('')
}

function renderChildren(node: DomNode): string {
  return (node.children ?? []).map(renderNode).join('')
}

function renderNode(node: DomNode): string {
  if (node.type === 'text') return textNode(node)
  if (node.type !== 'tag') return ''
  const tag = (node.tagName ?? '').toLowerCase()
  switch (tag) {
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      const text = renderChildren(node).replace(/\s+/g, ' ').trim()
      if (!text) return ''
      const level = Number(tag.slice(1))
      return `\n\n${'#'.repeat(level)} ${text}\n\n`
    }
    case 'br':
      return '\n'
    case 'hr':
      return '\n\n---\n\n'
    case 'p':
      return `\n\n${renderChildren(node)}\n\n`
    case 'a': {
      const text = renderChildren(node).trim()
      const href = node.attribs?.href?.trim()
      if (!href) return text
      if (!text) return ''
      return `[${text}](${href})`
    }
    case 'img': {
      const src = node.attribs?.src?.trim()
      if (!src) return ''
      const alt = (node.attribs?.alt ?? '').trim()
      return `![${alt}](${src})`
    }
    case 'strong':
    case 'b': {
      const text = renderChildren(node).trim()
      return text ? `**${text}**` : ''
    }
    case 'em':
    case 'i': {
      const text = renderChildren(node).trim()
      return text ? `*${text}*` : ''
    }
    case 'code': {
      const text = rawText(node).replace(/\s+/g, ' ').trim()
      return text ? `\`${text}\`` : ''
    }
    case 'pre': {
      const text = rawText(node).replace(/\n+$/u, '')
      if (!text.trim()) return ''
      return `\n\n\`\`\`\n${text}\n\`\`\`\n\n`
    }
    case 'blockquote': {
      const inner = normalize(renderChildren(node))
      if (!inner) return ''
      return `\n\n${inner.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')}\n\n`
    }
    case 'ul':
      return renderList(node, false)
    case 'ol':
      return renderList(node, true)
    case 'table':
      return renderTable(node)
    default:
      if (BLOCK.has(tag)) return `\n\n${renderChildren(node)}\n\n`
      return renderChildren(node)
  }
}

function renderList(node: DomNode, ordered: boolean): string {
  const items = (node.children ?? []).filter(
    (child) => child.type === 'tag' && (child.tagName ?? '').toLowerCase() === 'li',
  )
  if (items.length === 0) return `\n\n${renderChildren(node)}\n\n`
  const lines = items.map((item, index) => {
    const marker = ordered ? `${index + 1}. ` : '- '
    const inner = normalize(renderChildren(item))
    if (!inner) return marker.trim()
    const [first, ...rest] = inner.split('\n')
    return `${marker}${first ?? ''}${rest.map((line) => (line ? `\n${' '.repeat(marker.length)}${line}` : '')).join('')}`
  })
  return `\n\n${lines.join('\n')}\n\n`
}

function tableRows(node: DomNode): DomNode[] {
  const rows: DomNode[] = []
  const visit = (current: DomNode): void => {
    for (const child of current.children ?? []) {
      if (child.type !== 'tag') continue
      const tag = (child.tagName ?? '').toLowerCase()
      if (tag === 'tr') rows.push(child)
      else if (tag !== 'table') visit(child)
    }
  }
  visit(node)
  return rows
}

function renderTable(node: DomNode): string {
  const rows = tableRows(node)
  if (rows.length === 0) return `\n\n${renderChildren(node)}\n\n`
  const cellsOf = (row: DomNode): void | string[] => {
    const cells = (row.children ?? []).filter(
      (child) =>
        child.type === 'tag' &&
        ((child.tagName ?? '').toLowerCase() === 'td' || (child.tagName ?? '').toLowerCase() === 'th'),
    )
    return cells.map((cell) =>
      normalize(renderChildren(cell)).replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|'),
    )
  }
  const rendered = rows.map((row) => cellsOf(row) as string[])
  const header = rendered[0] ?? []
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rendered.slice(1).map((cells) => `| ${cells.join(' | ')} |`),
  ]
  return `\n\n${lines.join('\n')}\n\n`
}

function normalize(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/u, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 把渲染后的 HTML 转成 Markdown；页面结构外的噪声一律丢弃。 */
export function toMarkdown(html: string, options: MarkdownOptions = {}): string {
  const $ = load(html)
  $(NOISE).remove()
  if (options.onlyMainContent) $(BOILERPLATE).remove()
  const root = ($('body').get(0) ?? $.root().get(0)) as DomNode | undefined
  if (!root) return normalize(html)
  return normalize(renderNode(root))
}
