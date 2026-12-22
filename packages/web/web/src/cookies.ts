/**
 * 站点会话 Cookie：由部署方在 `.env` 中显式配置，按域名携带。
 *
 * 只放一份「域名 → Cookie 头」映射，不存登录态；未命中的主机不带任何凭据。
 * Cookie 只从环境变量读，不写进源码、配置或模型上下文。
 *
 * @module @coridis/web/cookies
 */

export interface SiteCookie {
  /** 域名后缀：`douyin.com` 同时匹配 `www.douyin.com` 与 `douyin.com`。 */
  readonly domain: string
  /** 原样的 `Cookie` 请求头值，例如 `sessionid=...; ttwid=...`。 */
  readonly cookie: string
}

/**
 * 解析 `CORIDIS_SITE_COOKIES`：JSON 对象，键为域名后缀，值为 Cookie 头。
 *
 * 非法输入返回空列表：配置写错时宁可一个都不带，也不把 Cookie 发给猜出来的主机。
 */
export function parseSiteCookies(raw: string | undefined): readonly SiteCookie[] {
  if (!raw?.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return []
  const out: SiteCookie[] = []
  for (const [domain, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== 'string') continue
    const cleaned = domain.trim().toLowerCase().replace(/^\./, '')
    if (!cleaned || value.trim() === '') continue
    out.push({ domain: cleaned, cookie: value.trim() })
  }
  // 更长的后缀优先：`a.example.com` 应先于 `example.com` 命中
  return out.sort((left, right) => right.domain.length - left.domain.length)
}

/** 主机是否命中域名后缀；必须落在点边界上，`badexample.com` 不命中 `example.com`。 */
export function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`)
}

/**
 * 取某个 URL 应携带的 Cookie 头；没有匹配的域名返回 undefined。
 *
 * 只对 HTTPS 与本地回环地址发送：明文 HTTP 会把会话凭据暴露在链路上。
 */
export function siteCookieFor(cookies: readonly SiteCookie[], url: string): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'https:' && !/^localhost$|^127\.0\.0\.1$|^\[::1\]$/.test(parsed.hostname)) {
    return undefined
  }
  const host = parsed.hostname.toLowerCase()
  const hit = cookies.find((item) => hostMatches(host, item.domain))
  return hit?.cookie
}
