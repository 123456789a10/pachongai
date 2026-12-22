/**
 * HTML 解析 Service Definition：把一段 HTML 变成结构化条目（`ctx.html`）。
 *
 * 本包只定义契约，不提供实现。`html-cheerio`（静态解析）与未来的
 * `html-browser`（渲染后解析）都实现同一个 `HtmlParser`，工具与清洗插件因此
 * 无需感知后端差异。
 *
 * @module @coridis/html
 */

import { Service, type Context } from '@deepseek-ai/cordis'

declare module '@deepseek-ai/cordis' {
  interface Context {
    html: HtmlParser
  }
}

/** 字段名到取值规则的映射。规则以 `@` 开头时取条目自身的属性，否则取条目内的匹配文本。 */
export type HtmlFieldMap = Readonly<Record<string, string>>

export interface HtmlQueryRequest {
  readonly html: string
  /** 条目选择器；每个命中项产出一行。 */
  readonly itemSelector: string
  /** 每行要抽哪些字段；留空时整块文本作为 `text` 字段。 */
  readonly fields?: HtmlFieldMap
  /** 最多返回多少行。 */
  readonly limit?: number
}

export interface HtmlQueryResult {
  readonly rows: readonly Readonly<Record<string, string>>[]
  /** 命中总数，用于判断是否被 `limit` 截断。 */
  readonly total: number
  readonly truncated: boolean
}

export interface HtmlImage {
  /** 图片地址，原样保留（可能是相对地址），由调用方结合页面地址解析。 */
  readonly src: string
  /** 图注：`alt` 或所在 `figure` 的 `figcaption` 文本（优先 `figcaption`）；没有时省略。 */
  readonly caption?: string
}

export interface HtmlTextResult {
  readonly title: string
  /** 已去除脚本、样式与多余空白的正文。 */
  readonly text: string
  /** 页面 JSON-LD 结构化数据，序列化为 JSON 字符串；没有时省略。 */
  readonly structured?: string
  /**
   * 正文区图片，按出现顺序去重；没有图片时省略。
   */
  readonly images?: readonly HtmlImage[]
}

export interface HtmlOutlineResult {
  readonly title: string
  /** 带 class / id 的节点骨架：按 DOM 顺序缩进，重复兄弟组只列一次并标注数量。 */
  readonly text: string
}

/** HTML 解析提供者契约。实现必须丢弃脚本内容，不得执行页面中的任何代码。 */
export abstract class HtmlParser extends Service {
  constructor(ctx: Context) {
    super(ctx, 'html')
  }

  /** 按条目选择器抽取结构化数据。选择器非法时抛出结构化错误。 */
  abstract query(request: HtmlQueryRequest): Promise<HtmlQueryResult>

  /** 抽取标题与可读正文。 */
  abstract text(html: string): Promise<HtmlTextResult>

  /**
   * 抽取紧凑的结构骨架，供模型挑选 `itemSelector`。
   *
   * 清洗后的正文不含标签，模型只能盲猜选择器；整页 DOM 又太大读不完。
   * 骨架只列带 class / id 的节点，并把同类兄弟折叠成「× n」。
   */
  abstract outline(html: string): Promise<HtmlOutlineResult>
}
