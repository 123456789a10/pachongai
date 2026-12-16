import { extractText } from 'unpdf'
import { WebError } from '@coridis/web'

/** Content-Type 常被站点标错，PDF 文件头能兜底识别。 */
export function isPdf(contentType: string | undefined, bytes: Uint8Array): boolean {
  if (/application\/pdf/i.test(contentType ?? '')) return true
  return bytes.length >= 5 && new TextDecoder('latin1').decode(bytes.subarray(0, 5)) === '%PDF-'
}

/**
 * 从 PDF 里提取文字层。
 *
 * 按页合并为一段纯文本，交给上层截断。扫描件没有文字层，抽出来是空的，
 * 这里直接报错，不让一页空白冒充正文。
 */
export async function extractPdfText(bytes: Uint8Array): Promise<string> {
  let text: string
  try {
    const result = await extractText(bytes, { mergePages: true })
    text = result.text
  } catch (error) {
    throw new WebError(
      `PDF 解析失败：${error instanceof Error ? error.message : String(error)}`,
      'WEB_PROVIDER_INVALID_RESPONSE',
    )
  }
  if (text.trim().length === 0) {
    throw new WebError(
      '该 PDF 没有可提取的文字层（可能是扫描件）；本机解析只读取文字层，请改用其他来源或该 PDF 所在页面的文字说明',
      'WEB_PROVIDER_INVALID_RESPONSE',
    )
  }
  return text
}
