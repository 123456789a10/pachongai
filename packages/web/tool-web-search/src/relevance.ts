import type { WebSearchSource } from '@coridis/web'

/** 查询的语言类别，经验按此分开积累：同一个后端对中英文表现差别很大。 */
export type QueryKind = 'zh' | 'en'

const CJK = /[㐀-鿿]/u

/** 汉字占非空白字符的一半以上视为中文查询。 */
export function queryKind(query: string): QueryKind {
  let cjk = 0
  let visible = 0
  for (const char of query) {
    if (/\s/u.test(char)) continue
    visible += 1
    if (CJK.test(char)) cjk += 1
  }
  return cjk * 2 >= visible ? 'zh' : 'en'
}

/**
 * 查询词的匹配单元：英文取词，中文取二元组。
 *
 * 中文不按空格切分（搜索引擎本身也不切），二元组足以判断结果是否真的谈到了查询主题。
 */
export function termsOf(query: string): string[] {
  const lower = query.toLowerCase()
  const words = lower.match(/[a-z0-9]{2,}/gu) ?? []
  const grams: string[] = []
  for (const run of lower.match(/[㐀-鿿]+/gu) ?? []) {
    if (run.length === 1) grams.push(run)
    for (let index = 0; index + 1 < run.length; index += 1) grams.push(run.slice(index, index + 2))
  }
  return [...new Set([...words, ...grams])]
}

/**
 * 相关性：前 5 条结果里，有多少条提到了至少一半的查询词。
 *
 * 结构质量分（条数、标题、摘要、来源多样性）对所有后端几乎都是满分，区分不出
 * 「谁更懂这个查询」；相关性才反映这一点。取前 5 条是因为模型通常只看这些。
 */
export function relevanceOf(sources: readonly WebSearchSource[], query: string): number {
  const terms = termsOf(query)
  if (sources.length === 0 || terms.length === 0) return 0
  const top = sources.slice(0, 5)
  let hits = 0
  for (const source of top) {
    const text = `${source.title ?? ''} ${source.snippet ?? ''} ${source.summary ?? ''}`.toLowerCase()
    const matched = terms.filter((term) => text.includes(term)).length
    if (matched * 2 >= terms.length) hits += 1
  }
  return hits / top.length
}
