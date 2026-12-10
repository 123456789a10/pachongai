import { WebError } from '@coridis/web'

export interface DownloadOptions {
  /** 单次下载超时（ms）。 */
  readonly timeoutMs: number
  /** 体积上限（字节）；超出即放弃，不把内存交给一个超大扫描件。 */
  readonly maxBytes: number
}

export interface DownloadedFile {
  readonly status: number
  readonly contentType: string | undefined
  readonly bytes: Uint8Array
}

/**
 * 按魔数判断是不是 PDF。
 *
 * Content-Type 不可信：政府站点的 PDF 常被标成 `application/octet-stream`，
 * 出错页又会标成 `application/pdf`。规范要求 PDF 头部 1 KB 内出现 `%PDF-`。
 */
export function isPdf(bytes: Uint8Array): boolean {
  return new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')
}

/** 直连下载 PDF 字节流。只有拿到完整文件才能解析，因此不做流式处理。 */
export async function download(
  url: string,
  options: DownloadOptions,
  signal: AbortSignal,
): Promise<DownloadedFile> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)])
  const response = await fetch(url, {
    signal: deadline,
    redirect: 'follow',
    headers: { accept: 'application/pdf,application/octet-stream;q=0.9,*/*;q=0.5' },
  })
  if (!response.ok) {
    throw new WebError(`下载失败：HTTP ${response.status}`, 'WEB_PROVIDER_ERROR')
  }

  const declared = Number(response.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > options.maxBytes) {
    throw new WebError(
      `文件过大（${(declared / 1024 / 1024).toFixed(1)} MB，上限 ${(options.maxBytes / 1024 / 1024).toFixed(0)} MB）`,
      'WEB_PROVIDER_ERROR',
    )
  }

  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of response.body ?? []) {
    total += chunk.length
    // 没有 Content-Length 时只能边读边数，超限立刻断开，别先下完再判
    if (total > options.maxBytes) {
      throw new WebError(
        `文件超过 ${(options.maxBytes / 1024 / 1024).toFixed(0)} MB 上限，已中止下载`,
        'WEB_PROVIDER_ERROR',
      )
    }
    chunks.push(Buffer.from(chunk))
  }

  const bytes = new Uint8Array(Buffer.concat(chunks))
  if (!isPdf(bytes)) {
    const type = response.headers.get('content-type') ?? '未知类型'
    throw new WebError(`该地址返回的不是 PDF（${type}），可能已跳转到登录页或错误页`, 'WEB_PROVIDER_INVALID_RESPONSE')
  }

  return { status: response.status, contentType: response.headers.get('content-type') ?? undefined, bytes }
}
