/** 校验并去重检索词；空白项与超限都在这里失败。 */
export function parseQueries(value: unknown, maxQueries: number): string[] {
  if (!Array.isArray(value)) throw new Error('queries 必须是字符串数组')
  const queries = value.map((item) => typeof item === 'string' ? item.trim() : '')
  if (queries.length === 0) throw new Error('queries 至少需要一条')
  if (queries.length > maxQueries) throw new Error(`queries 一次至多 ${maxQueries} 条`)
  if (queries.some((query) => query.length === 0)) throw new Error('每条 query 都不能为空白')
  return [...new Set(queries)]
}

/**
 * 去掉标点与空白、把非年份的长数字折叠成 `#` 后的检索骨架。
 *
 * 用来识别「只换了数字」的试探：`赵泠 回答 21,526` 与 `赵泠 回答 21,477`
 * 骨架相同；年份（2024、2025）与四位以内的数字原样保留，换年份的检索不算重复。
 */
export function querySkeleton(query: string): string {
  return query
    .toLowerCase()
    .replace(/\d[\d,]*\d/gu, (token) => {
      const digits = token.replace(/,/gu, '')
      return digits.length >= 5 && !/^(?:19|20)\d{2}$/u.test(digits) ? '#' : digits
    })
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}
