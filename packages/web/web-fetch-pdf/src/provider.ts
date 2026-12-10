import { extractText, getDocumentProxy } from 'unpdf'
import { WebError, type WebFetchProvider, type WebFetchRequest, type WebFetchResult } from '@coridis/web'
import { download, type DownloadOptions } from './transport.js'

export const PDF_FETCH_PROVIDER_ID = 'pdf'

export interface PdfOptions extends DownloadOptions {
  /** 最多解析多少页。 */
  readonly maxPages: number
}

/**
 * 直连下载并用 unpdf 抽取文本。
 *
 * 只在 URL 指向 PDF 时才会被选中，因此这里不做格式猜测：下载后按魔数确认，
 * 不是 PDF 就如实报错，让调用方回到普通抓取路径。
 */
export class PdfFetchProvider implements WebFetchProvider {
  readonly id = PDF_FETCH_PROVIDER_ID

  constructor(private readonly options: PdfOptions) {}

  available(): boolean {
    return true
  }

  async fetch(request: WebFetchRequest, signal: AbortSignal): Promise<WebFetchResult> {
    const file = await download(request.url, this.options, signal)
    const pdf = await getDocumentProxy(file.bytes)
    const totalPages = pdf.numPages
    const pages = Array.from({ length: Math.min(totalPages, this.options.maxPages) }, (_, index) => index + 1)

    let text: string
    try {
      text = (await extractText(pdf, { pages, mergePages: true })).text
    } catch (error) {
      throw new WebError(
        `PDF 文本抽取失败：${error instanceof Error ? error.message : String(error)}`,
        'WEB_PROVIDER_ERROR',
      )
    }

    const body = text.replace(/\n{3,}/gu, '\n\n').trim()
    if (body.length === 0) {
      throw new WebError(
        `PDF 共 ${totalPages} 页但没有可抽取的文字，可能是扫描件（需要 OCR）`,
        'WEB_PROVIDER_INVALID_RESPONSE',
      )
    }

    // 截断页数时要说明，否则模型会以为读到的是全文
    const note =
      totalPages > pages.length ? `\n\n[PDF 共 ${totalPages} 页，此处为前 ${pages.length} 页]` : ''
    return {
      url: request.url,
      status: file.status,
      contentType: 'text/plain; charset=utf-8',
      text: `${body}${note}`,
    }
  }
}
