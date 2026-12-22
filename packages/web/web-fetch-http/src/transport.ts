import { gunzipSync } from 'node:zlib'
import { WebError, siteCookieFor, type SiteCookie } from '@coridis/web'
import { extractPdfText, isPdf } from './pdf.js'

export interface HttpOptions {
  /** 单次请求超时（ms）。 */
  readonly timeoutMs: number
  /** 响应体上限（字节）；HTML 页面正常在 1 MB 以内，超过多半是二进制文件。 */
  readonly maxBytes: number
  /** 发送的 User-Agent。 */
  readonly userAgent: string
  /** 发送的 Accept-Language；中文站点会据此返回中文页面而不是 404。 */
  readonly acceptLanguage: string
  /** 部署方为本机账号配置的站点会话；只在 HTTPS 且域名命中时携带。 */
  readonly siteCookies?: readonly SiteCookie[]
}

export interface HttpResult {
  readonly status: number
  readonly contentType: string | undefined
  readonly text: string
  /** 抓到的是一张图片时的字节内容；此时 `text` 为空。 */
  readonly image?: { readonly mediaType: string; readonly data: string }
  /** 跟随重定向后实际拿到内容的地址；与原请求不同即说明被重定向过。 */
  readonly finalUrl: string
}

/**
 * 浏览器会发送、缺失时部分站点直接拒绝的请求头。
 *
 * 同源 `Referer` 用来对付图床的防盗链：新浪图床（`*.sinaimg.cn`）对
 * `Mozilla/5.0 (compatible; ...)` 这类浏览器样式 UA 且没有 `Referer` 的请求回 403，
 * 带上同源地址即恢复 200；普通站点不校验该头，带上不影响。
 */
function headers(options: HttpOptions, url: string): Record<string, string> {
  const cookie = siteCookieFor(options.siteCookies ?? [], url)
  let referer: string | undefined
  try {
    referer = new URL(url).origin + '/'
  } catch {
    referer = undefined
  }
  return {
    'user-agent': options.userAgent,
    'accept-language': options.acceptLanguage,
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'accept-encoding': 'gzip, deflate, br',
    ...(referer ? { referer } : {}),
    ...(cookie ? { cookie } : {}),
  }
}

/**
 * 判断响应体是不是文本。
 *
 * 政府站点与老式 CMS 常把 HTML 标成 `application/octet-stream`，只看
 * Content-Type 会误判；反过来，二进制文件也可能标成 `text/html`。
 * 因此两类都看：类型像文本就认，类型不明时再按前几个字节是否可打印判断。
 */
export function isTextual(contentType: string | undefined, bytes: Uint8Array): boolean {
  const type = (contentType ?? '').toLowerCase()
  if (/^(?:text\/|application\/(?:xhtml|xml|json)|application\/javascript)/.test(type)) return true
  if (/^(?:image\/|audio\/|video\/|application\/pdf|application\/zip|application\/octet-stream)/.test(type)) {
    // octet-stream 仍可能是 HTML，交给下面的字节判断；其余二进制直接排除
    if (!type.startsWith('application/octet-stream')) return false
  }
  // PDF、ZIP、图片都有明显的二进制魔数，前 512 字节里出现 NUL 就当作二进制
  return !bytes.subarray(0, 512).includes(0)
}

/**
 * 按响应头与文档头部声明的字符集解码。
 *
 * 中文站点有相当一部分仍是 GB18030/GBK，按 UTF-8 硬解会得到满屏乱码，
 * 而乱码一旦进入模型上下文就无法挽回。优先级：响应头 charset →
 * `<meta charset>` → `<meta http-equiv>` → UTF-8。
 */
export function decode(bytes: Uint8Array, contentType: string | undefined): string {
  const declared =
    /charset=["']?([\w-]+)/i.exec(contentType ?? '')?.[1] ??
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(new TextDecoder('latin1').decode(bytes.subarray(0, 4096)))?.[1]

  // gb2312/gbk 都按超集 gb18030 解，避免生僻字被替换成问号
  const charset = (declared ?? 'utf-8').toLowerCase().replace(/^gbk$|^gb2312$/, 'gb18030')
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

/**
 * 识别图片的类型：模型读图只认 PNG、JPEG、GIF、WebP，按魔数判断，
 * 不依赖服务端给的 Content-Type（某些图床把它标成 octet-stream）。
 */
export function imageMediaType(bytes: Uint8Array): string | undefined {
  const at = (offset: number): number => bytes[offset] ?? -1
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'image/png'
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg'
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46) return 'image/gif'
  if (
    at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 &&
    at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50
  ) return 'image/webp'
  return undefined
}

/**
 * 手动跟随重定向：每一跳都按当前地址重新算请求头。
 *
 * 不交给 `fetch` 的 `redirect: 'follow'`，因为 Cookie 只能发给命中域名的跳，
 * 站点把它重定向到第三方主机时不能把凭据一并带过去。
 */
async function fetchFollowing(url: string, options: HttpOptions, signal: AbortSignal): Promise<Response> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)])
  let current = url
  for (let hop = 0; hop < 10; hop += 1) {
    const response = await fetch(current, {
      signal: deadline,
      redirect: 'manual',
      headers: headers(options, current),
    })
    const location = response.headers.get('location')
    if (response.status < 300 || response.status >= 400 || !location) return response
    // 重定向响应不带正文，先释放连接再发下一跳
    await response.body?.cancel().catch(() => undefined)
    current = new URL(location, current).toString()
  }
  throw new WebError(`重定向次数过多（超过 10 次）：${url}`, 'WEB_PROVIDER_ERROR')
}

/** 直连抓取：自己发请求、自己解码，不经过任何远端服务。 */
export async function fetchHttp(
  url: string,
  options: HttpOptions,
  signal: AbortSignal,
): Promise<HttpResult> {
  const response = await fetchFollowing(url, options, signal)
  if (!response.ok) {
    throw new WebError(`直连抓取失败：HTTP ${response.status} ${response.statusText}`, 'WEB_PROVIDER_ERROR')
  }

  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of response.body ?? []) {
    total += chunk.length
    if (total > options.maxBytes) {
      throw new WebError(
        `响应超过 ${(options.maxBytes / 1024 / 1024).toFixed(0)} MB 上限，已中止`,
        'WEB_PROVIDER_ERROR',
      )
    }
    chunks.push(Buffer.from(chunk))
  }

  const bytes = new Uint8Array(Buffer.concat(chunks))
  const contentType = response.headers.get('content-type') ?? undefined
  if (isPdf(contentType, bytes)) {
    const text = await extractPdfText(bytes)
    return { status: response.status, contentType, text, finalUrl: response.url || url }
  }
  let body = bytes
  // 站点地图常以 .xml.gz 提供：`Content-Encoding` 由 fetch 自动解开，但文件本身
  // 是 gzip 时不会，这里按魔数补一次解压，否则会被当成二进制拒绝
  if (bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      body = new Uint8Array(gunzipSync(bytes))
    } catch {
      // 不是合法 gzip 就按原字节走下面的判定
    }
  }
  const imageType = imageMediaType(body)
  if (imageType) {
    return {
      status: response.status,
      contentType,
      text: '',
      image: { mediaType: imageType, data: Buffer.from(body).toString('base64') },
      finalUrl: response.url || url,
    }
  }
  if (!isTextual(contentType, body)) {
    throw new WebError(
      `该地址返回的不是网页文本（${contentType ?? '未知类型'}）；压缩包等二进制文件不在直连抓取范围内`,
      'WEB_PROVIDER_INVALID_RESPONSE',
    )
  }

  return { status: response.status, contentType, text: decode(body, contentType), finalUrl: response.url || url }
}
