/** 校验并去重检索词；空白项与超限都在这里失败。 */
export function parseQueries(value: unknown, maxQueries: number): string[] {
  if (!Array.isArray(value)) throw new Error('queries 必须是字符串数组')
  const queries = value.map((item) => typeof item === 'string' ? item.trim() : '')
  if (queries.length === 0) throw new Error('queries 至少需要一条')
  if (queries.length > maxQueries) throw new Error(`queries 一次至多 ${maxQueries} 条`)
  if (queries.some((query) => query.length === 0)) throw new Error('每条 query 都不能为空白')
  return [...new Set(queries)]
}
