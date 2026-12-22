/**
 * cheerio 静态解析后端（提供 `ctx.html`）。
 *
 * 只做 DOM 查询与文本规整，不发起网络请求、不执行脚本。渲染后才出现的内容
 * 由未来的 `html-browser` provider 负责，工具层无需改动。
 *
 * @module @coridis/html-cheerio
 */

import { load } from 'cheerio'
import {
  HtmlParser,
  type HtmlImage,
  type HtmlOutlineResult,
  type HtmlQueryRequest,
  type HtmlQueryResult,
  type HtmlTextResult,
} from '@coridis/html'

/** 折叠空白并去掉首尾。 */
function tidy(input: string): string {
  return input.replace(/\s+/g, ' ').trim()
}

/** 块级标签：抽取正文前先在那里断开，否则相邻单元格、行内块会粘成一个数。 */
const BLOCK = 'address,article,aside,blockquote,br,dd,div,dl,dt,figcaption,figure,footer,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,tbody,td,tfoot,th,thead,tr,ul'

/**
 * 抽正文：先把块级边界换成换行，再把 `<br>` 留成换行。
 *
 * 压缩或没有缩进的页面里 `<td>2024</td><td>12345</td>` 之间本来就没有空白，
 * 直接取 `.text()` 会得到 `2024123456.7%`，模型据此读数只会读错。
 */
function blockText($: ReturnType<typeof load>, selector: string): string {
  const root = $(selector)
  root.find(BLOCK).prepend('\n')
  return tidy(root.text())
}

/** cheerio 解析出的节点里，骨架只关心这几种字段。 */
interface Node {
  type?: string
  tagName?: string
  attribs?: Record<string, string>
  children?: Node[]
}

/** 骨架里要跳过的节点：与正文清洗一致，不承载可读内容。 */
const NOISE = 'script,style,noscript,svg,iframe,canvas,template'
const SKIP = new Set(['head', ...NOISE.split(',')])

/**
 * 正文清洗时移除的站点框架节点。
 *
 * 页眉、页脚、导航与侧栏里的链接文字会把正文淹没：模型读长文本就吃力，再把
 * 几十条栏目导航塞进上下文只会增加噪声、压缩有效信息。JSON-LD 脚本在
 * `NOISE` 清理之前已经另行抽取，不受影响。
 */
const BOILERPLATE = 'header,footer,nav,aside,[role=banner],[role=navigation],[role=contentinfo],[role=complementary]'

/** JSON-LD 最多输出多少字符，防止大型结构化数据撑爆上下文。 */
const JSON_LD_LIMIT = 2_000

/** 同类兄弟的展开上限：超过就只列前两个，末尾标「× n」。 */
const SIBLING_LIMIT = 3

/** 骨架最多输出多少行，防止超大页面撑爆上下文。 */
const OUTLINE_LINES = 300

/** 匿名但承载「条目集合」的标签；穿透它们会让子选择器落空，必须写进路径。 */
const STRUCTURAL = new Set(['ul', 'ol', 'table', 'tbody', 'thead', 'dl', 'select'])

function signature(node: Node): string {
  const attribs = node.attribs ?? {}
  // 带数字的 id 多半是逐条递增的（`post-173573`），不能当选择器用，索性不显示
  const id = attribs.id && !/\d/.test(attribs.id) ? `#${attribs.id}` : ''
  const classes = (attribs.class ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 3)
  return (node.tagName ?? '') + id + classes.map((name) => `.${name}`).join('')
}

/**
 * 判同只比标签与 class：列表条目常带递增的 id（`post-173573`、`post-173530`），
 * 带上 id 就一条也折不起来，骨架会被 20 个条目撑爆。
 */
function groupKey(node: Node): string {
  const tag = node.tagName ?? ''
  const classes = (node.attribs?.class ?? '').trim().split(/\s+/).filter(Boolean).sort().join('.')
  const id = (node.attribs?.id ?? '').replace(/\d+/g, '*')
  return `${tag}.${classes}#${id}`
}

function isNamed(node: Node): boolean {
  return Boolean(node.attribs?.id || node.attribs?.class?.trim())
}

/** 节点自身没有直接文本时，退回第一个后代节点的文本，免得标题位置只留个空标签。 */
function preview(node: Node): string {
  const own = tidy((node.children ?? []).filter((child) => child.type === 'text').map((child) => (child as { data?: string }).data ?? '').join(''))
  if (own) return own.length > 40 ? `${own.slice(0, 40)}…` : own
  const first = (node.children ?? []).find((child) => child.type === 'tag') as Node | undefined
  const text = first ? tidy(collectText(first)) : ''
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}

/** 只收真正的文本节点：页面里注释掉的 `<li>` 片段不是内容，混进骨架会误导模型。 */
function collectText(node: Node): string {
  if (node.type === 'text') return (node as { data?: string }).data ?? ''
  if (node.type !== 'tag' || SKIP.has(node.tagName ?? '')) return ''
  return (node.children ?? []).map(collectText).join(' ')
}

/**
 * 收集骨架行：只记录带 class / id 的节点，无名容器不占层级直接穿透。
 *
 * 穿透不代表没有这一层。`div.list-content` 下面隔着 `ul` 才是条目 `li`，
 * 只画命名节点会让模型以为它们是父子，写出 `div.list-content > li` 这种必然
 * 落空的选择器。因此列表与表格的结构标签作为路径前缀带在子行前面
 * （`ul > li  × 15`）；重复出现的无名容器本身也单独成行，它多半正是条目容器。
 *
 * 列表页的条目容器通常同名重复，同类兄弟超过 `SIBLING_LIMIT` 个时折叠成
 * 「× n」，既让模型看出重复结构，又不会把 20 条条目各列一遍。
 */
function collect(node: Node, depth: number, out: string[], via: readonly string[] = []): void {
  if (node.type !== 'tag' || SKIP.has(node.tagName ?? '')) return
  const kids = (node.children ?? []).filter((child) => child.type === 'tag' && !SKIP.has(child.tagName ?? ''))
  const seen = new Set<string>()
  const seenAnonymous = new Set<string>()
  const prefix = via.length > 0 ? `${via.join(' > ')} > ` : ''

  for (const child of kids) {
    if (!isNamed(child)) {
      const tag = child.tagName ?? ''
      const nested = (child.children ?? []).some((item) => item.type === 'tag' && !SKIP.has(item.tagName ?? ''))
      if (!nested) {
        // 无 class 的叶子常放着日期、点击数这类字段，模型据此才知道怎么取
        const text = preview(child)
        if (text) out.push(`${'  '.repeat(depth)}${prefix}${tag}  "${text}"`)
        continue
      }
      const same = kids.filter((item) => !isNamed(item) && item.tagName === tag).length
      if (same > 1) {
        if (seenAnonymous.has(tag)) continue
        seenAnonymous.add(tag)
        out.push(`${'  '.repeat(depth)}${prefix}${tag}  × ${same}`)
        collect(child, depth + 1, out)
        continue
      }
      collect(child, depth, out, STRUCTURAL.has(tag) ? [...via, tag] : via)
      continue
    }
    const key = groupKey(child)
    const same = kids.filter((item) => isNamed(item) && groupKey(item) === key).length
    if (same > SIBLING_LIMIT) {
      if (seen.has(key)) continue
      seen.add(key)
    }
    const text = preview(child)
    const label = text ? `${signature(child)}  "${text}"` : signature(child)
    const tail = same > SIBLING_LIMIT ? `  × ${same}` : ''
    out.push(`${'  '.repeat(depth)}${prefix}${label}${tail}`)
    collect(child, depth + 1, out)
  }
}

function outlineHtml(html: string): { title: string; text: string } {
  const $ = load(html)
  const title = tidy($('title').first().text())
  const root = ($('body').get(0) ?? $.root().get(0)) as Node | undefined
  const lines: string[] = []
  if (root) collect(root, 0, lines)
  return { title, text: lines.slice(0, OUTLINE_LINES).join('\n') }
}

interface Rule {
  /** 条目内选择器；`''` 表示取条目自身。 */
  selector: string
  /** 要取的属性；`undefined` 表示取文本。 */
  attribute?: string
}

/**
 * 把字段取值规则拆成「选择器 + 属性」。
 *
 * 支持四种写法：`@href`（条目自身属性）、`@tagName`（条目标签名）、
 * `a@href`（条目内 a 的属性）、`.title`（条目内文本）。
 * 模型常猜成 `attr:href` 或 `a@text`，这里一并接受，省得它为语法反复试探。
 */
export function parseRule(raw: string): Rule {
  const rule = raw.trim()
  if (!rule || rule === '.' || rule === ':scope') return { selector: '' }

  const alias = /^(?:attr|attribute):(.+)$/i.exec(rule)
  if (alias?.[1]) return { selector: '', attribute: alias[1].trim() }

  const at = rule.lastIndexOf('@')
  if (at === 0) {
    const attribute = rule.slice(1).trim()
    return attribute === 'tagName' ? { selector: '', attribute: '@tagName' } : { selector: '', attribute }
  }
  if (at > 0) {
    const selector = rule.slice(0, at).trim()
    const attribute = rule.slice(at + 1).trim()
    // `span.date@text` 是「取该节点的文本」，与省略属性同义
    return attribute.toLowerCase() === 'text' ? { selector } : { selector, attribute }
  }
  return { selector: rule }
}

/**
 * 抽取页面里的 JSON-LD 结构化数据。
 *
 * 新闻、商品、组织、百科类站点常把标题、作者、日期、价格等字段写在
 * `<script type="application/ld+json">` 里，比正文里的自然语言更准确。
 * `@graph` 展开成顶层条目，无法解析的脚本跳过；超过上限按字符截断并标注。
 */
function extractJsonLd($: ReturnType<typeof load>): string | undefined {
  const entries: unknown[] = []
  for (const element of $('script[type="application/ld+json"]').toArray()) {
    const raw = $(element).text().trim()
    if (!raw) continue
    try {
      const parsed: unknown = JSON.parse(raw)
      const graph =
        parsed !== null && typeof parsed === 'object' && '@graph' in parsed
          ? (parsed as { '@graph': unknown })['@graph']
          : undefined
      if (Array.isArray(graph)) entries.push(...graph)
      else entries.push(parsed)
    } catch {
      // 站点写坏的内联 JSON 不阻塞正文抽取
    }
  }
  if (entries.length === 0) return undefined
  const serialized = JSON.stringify(entries.length === 1 ? entries[0] : entries)
  if (serialized.length <= JSON_LD_LIMIT) return serialized
  return `${serialized.slice(0, JSON_LD_LIMIT)}…[已截断]`
}

/**
 * 收集正文区图片与图注。
 *
 * 懒加载页面常把占位图放在 `src`、真实地址放在 `data-src` 等属性里，优先取后者；
 * `data:` 内联图与重复地址跳过。图注优先取所在 `figure` 的 `figcaption`，其次
 * `alt`；图注能把「配图到底画的是什么」先告诉模型，省掉一次盲抓无关图片的识图。
 */
function extractImages($: ReturnType<typeof load>, selector: string): HtmlImage[] {
  const seen = new Set<string>()
  const out: HtmlImage[] = []
  for (const element of $(`${selector} img`).toArray()) {
    const holder = $(element)
    const raw = (
      holder.attr('data-src') ??
      holder.attr('data-original') ??
      holder.attr('data-lazy-src') ??
      holder.attr('src') ??
      ''
    ).trim()
    if (!raw || raw.startsWith('data:') || seen.has(raw)) continue
    seen.add(raw)
    const caption = tidy(holder.closest('figure').find('figcaption').first().text() || holder.attr('alt') || '')
    out.push(caption ? { src: raw, caption } : { src: raw })
  }
  return out
}

/** 静态 HTML 解析提供者。 */
export class CheerioParser extends HtmlParser {
  override async query(request: HtmlQueryRequest): Promise<HtmlQueryResult> {
    const $ = load(request.html)
    // 条目选择器写错时 cheerio 抛的是伪类层面的原始异常，模型看不懂也改不动；
    // 换成一句可操作的话，再指出该换成什么选择器。
    const items = (() => {
      try {
        return $(request.itemSelector).toArray()
      } catch (error) {
        throw new Error(
          `item_selector 无法解析：${request.itemSelector}\n` +
            `原因：${(error as Error).message}\n` +
            '换成页面结构里真实存在的容器选择器（例如 `ul.news-list li`、`table tbody tr`）；' +
            '不确定结构时先调 web_fetch 并传 format=outline，拿到节点骨架再写。',
        )
      }
    })()
    const fields = request.fields ?? {}
    const names = Object.keys(fields)
    const limited =
      typeof request.limit === 'number'
        ? items.slice(0, Math.max(0, request.limit))
        : items

    const rows = limited.map((element) => {
      const row: Record<string, string> = {}
      if (names.length === 0) {
        row['text'] = tidy($(element).text())
        return row
      }
      for (const field of names) {
        const { selector, attribute } = parseRule(fields[field] ?? '')
        if (attribute === '@tagName') {
          row[field] = String((element as { tagName?: string }).tagName ?? '').toLowerCase()
          continue
        }
        try {
          const holder = !selector ? $(element) : $(element).find(selector).first()
          row[field] = tidy(attribute ? holder.attr(attribute) ?? '' : holder.text())
        } catch (error) {
          throw new Error(
            `字段「${field}」的选择器无法解析：${selector}\n` +
              `原因：${(error as Error).message}\n` +
              '支持的规则写法：`@href`（条目自身属性）、`@tagName`、`a@href`（条目内节点属性）、`.entry-title a`（条目内文本）。' +
              '先把 item_selector 指向条目容器，再用条目内的相对选择器取字段。',
          )
        }
      }
      return row
    })

    return { rows, total: items.length, truncated: rows.length < items.length }
  }

  override async text(html: string): Promise<HtmlTextResult> {
    const $ = load(html)
    const title = tidy($('title').first().text())
    const structured = extractJsonLd($)
    $(NOISE).remove()
    const selector = $('body').length > 0 ? 'body' : ':root'
    const full = blockText($, selector)
    const fullImages = extractImages($, selector)
    $(BOILERPLATE).remove()
    const stripped = blockText($, selector)
    // 整页内容都落在 nav / aside 里时剥完就是空的，退回未剥离的正文，不吞掉真实内容
    const text = stripped.length > 0 ? stripped : full
    const images = stripped.length > 0 ? extractImages($, selector) : fullImages
    return {
      title,
      text,
      ...(structured === undefined ? {} : { structured }),
      ...(images.length === 0 ? {} : { images }),
    }
  }

  override async outline(html: string): Promise<HtmlOutlineResult> {
    return outlineHtml(html)
  }
}

export default CheerioParser
