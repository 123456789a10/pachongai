/**
 * PDF 抓取后端，注册到 `ctx.web`。
 *
 * 直连下载 PDF 字节流，用 unpdf（pdf.js 的无依赖封装）抽文本。不走远端渲染：
 * 实测 Firecrawl 抓 22 MB 的统计年鉴超时 60 秒，直连下载 16 秒、本地解析 9 秒。
 *
 * 只处理公开 PDF：不绕过 robots、不处理加密文档，解析失败如实报错。
 *
 * @module @coridis/web-fetch-pdf
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { PdfFetchProvider } from './provider.js'

export { PdfFetchProvider, PDF_FETCH_PROVIDER_ID } from './provider.js'

export const name = 'web-fetch-pdf'

export const inject = ['web']

export interface Config {
  /** 单次下载超时（ms）；统计年鉴动辄二三十 MB。 */
  timeoutMs?: number
  /** 最多解析多少页；整本年鉴几百页，前几十页已覆盖目录与主要指标。 */
  maxPages?: number
  /** 下载体积上限（MB）；超大的扫描件对问答没有价值。 */
  maxBytesMb?: number
}

export const Config: z<Config> = z.object({
  timeoutMs: z.number().step(1).min(1).default(60_000),
  maxPages: z.number().step(1).min(1).default(40),
  maxBytesMb: z.number().step(1).min(1).default(40),
})

/** 注册 PDF provider。 */
export function apply(ctx: Context, config: Config): void {
  const provider = new PdfFetchProvider({
    timeoutMs: config.timeoutMs ?? 60_000,
    maxPages: config.maxPages ?? 40,
    maxBytes: (config.maxBytesMb ?? 40) * 1024 * 1024,
  })
  ctx.effect(() => ctx.web.registerFetchProvider(provider), 'web-fetch-pdf:register')
}
