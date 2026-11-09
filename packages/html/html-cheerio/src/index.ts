/**
 * cheerio 静态解析后端（提供 `ctx.html`）。
 *
 * 只做 DOM 查询与文本规整，不发起网络请求、不执行脚本。渲染后才出现的内容
 * 由未来的 `html-browser` provider 负责，工具层无需改动。
 *
 * @module @coridis/html-cheerio
 */

import { type Context } from '@deepseek-ai/cordis'
import { load } from 'cheerio'
import {
  HtmlParser,
  type HtmlQueryRequest,
  type HtmlQueryResult,
  type HtmlTextResult,
} from '@coridis/html'

/** 折叠空白并去掉首尾。 */
function tidy(input: string): string {
  return input.replace(/\s+/g, ' ').trim()
}

/** 正文抽取时先剔除的节点：不承载可读内容，且可能夹带脚本。 */
const NOISE = 'script,style,noscript,svg,iframe,canvas,template'

/** 静态 HTML 解析提供者。 */
export class CheerioParser extends HtmlParser {
  override async query(request: HtmlQueryRequest): Promise<HtmlQueryResult> {
    const $ = load(request.html)
    const items = $(request.itemSelector).toArray()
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
        const rule = fields[field] ?? ''
        const at = rule.lastIndexOf('@')
        if (at === 0) {
          // @href：取条目自身的属性
          row[field] = tidy($(element).attr(rule.slice(1)) ?? '')
        } else if (at > 0) {
          // a@href：在条目内找到 a，取它的属性
          const selector = rule.slice(0, at)
          const attribute = rule.slice(at + 1)
          const holder = selector === ':scope' ? $(element) : $(element).find(selector).first()
          row[field] = tidy(holder.attr(attribute) ?? '')
        } else if (rule === '.' || rule === ':scope') {
          row[field] = tidy($(element).text())
        } else {
          row[field] = tidy($(element).find(rule).first().text())
        }
      }
      return row
    })

    return { rows, total: items.length, truncated: rows.length < items.length }
  }

  override async text(html: string): Promise<HtmlTextResult> {
    const $ = load(html)
    const title = tidy($('title').first().text())
    $(NOISE).remove()
    const body = $('body').length > 0 ? $('body').text() : $.root().text()
    return { title, text: tidy(body) }
  }
}

export default CheerioParser
