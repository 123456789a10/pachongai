/**
 * 兼容 Firecrawl `POST /v2/scrape` 的本机 HTTP 服务。
 *
 * 请求体 `{ url, formats, onlyMainContent }`，响应 `{ success, data: { markdown | html } }`。
 * 渲染交给注入的 renderer（默认本机无头 Chrome）；Markdown 由渲染后的 DOM 转换而来。
 * 默认只监听回环地址，避免把本机渲染能力暴露到外网。
 *
 * @module @coridis/firecrawl-runner/server
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { ChromeRenderProvider, type Config as ChromeConfig } from '@coridis/web-render-chrome'
import { toMarkdown } from './markdown.js'

const MAX_BODY_BYTES = 256 * 1024

/** 渲染器只要求能取到渲染后的 HTML，便于测试注入。 */
export interface Renderer {
  fetch(
    request: { url: string; format: 'html' },
    signal: AbortSignal,
  ): Promise<{ text: string }>
}

export interface RunnerServerOptions {
  /** 监听地址；默认只监听回环。 */
  readonly host?: string
  /** 监听端口；0 表示由系统分配，默认 8787。 */
  readonly port?: number
  readonly renderer?: Renderer
  /** 未注入 renderer 时传给本机 Chrome 渲染后端的配置。 */
  readonly chrome?: ChromeConfig
}

export interface RunnerServerHandle {
  readonly server: Server
  readonly host: string
  readonly port: number
  close(): Promise<void>
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  response.end(body)
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    request.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(new Error(`请求体超过 ${MAX_BODY_BYTES} 字节上限`))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

interface ScrapeRequest {
  readonly url: string
  readonly wantMarkdown: boolean
  readonly wantHtml: boolean
  readonly onlyMainContent: boolean
}

function parseScrapeRequest(raw: string): ScrapeRequest {
  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    throw new Error('请求体不是合法 JSON')
  }
  if (typeof payload !== 'object' || payload === null) throw new Error('请求体必须是 JSON 对象')
  const body = payload as Record<string, unknown>

  if (typeof body['url'] !== 'string' || body['url'].trim() === '') {
    throw new Error('缺少 url 字段')
  }
  const url = body['url'].trim()
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`url 无法解析：${url}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`只支持 http 与 https 地址：${parsed.protocol}`)
  }

  const rawFormats = body['formats']
  let formats: string[] = ['markdown']
  if (rawFormats !== undefined) {
    if (!Array.isArray(rawFormats) || rawFormats.some((item) => typeof item !== 'string')) {
      throw new Error('formats 必须是字符串数组')
    }
    formats = rawFormats as string[]
  }
  const wantMarkdown = formats.includes('markdown')
  const wantHtml = formats.includes('html')
  if (!wantMarkdown && !wantHtml) {
    throw new Error('本 runner 只支持 formats: markdown 与 html')
  }

  const onlyMainContent = body['onlyMainContent'] !== false
  return { url, wantMarkdown, wantHtml, onlyMainContent }
}

/** 启动兼容 Firecrawl 的本机抓取服务。 */
export async function startRunnerServer(options: RunnerServerOptions = {}): Promise<RunnerServerHandle> {
  const host = options.host ?? '127.0.0.1'
  const listenPort = options.port ?? 8787
  const renderer = options.renderer ?? new ChromeRenderProvider(options.chrome ?? {})

  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url?.split('?')[0] !== '/v2/scrape') {
      sendJson(response, 404, { success: false, error: '只提供 POST /v2/scrape' })
      return
    }

    let scrape: ScrapeRequest
    try {
      scrape = parseScrapeRequest(await readBody(request))
    } catch (error) {
      sendJson(response, 400, { success: false, error: (error as Error).message })
      return
    }

    const controller = new AbortController()
    response.on('close', () => {
      if (!response.writableEnded) controller.abort()
    })

    try {
      const rendered = await renderer.fetch({ url: scrape.url, format: 'html' }, controller.signal)
      const data: Record<string, string> = {}
      if (scrape.wantHtml) data['html'] = rendered.text
      if (scrape.wantMarkdown) {
        data['markdown'] = toMarkdown(rendered.text, { onlyMainContent: scrape.onlyMainContent })
      }
      sendJson(response, 200, { success: true, data })
    } catch (error) {
      if (controller.signal.aborted) return
      sendJson(response, 500, { success: false, error: (error as Error).message })
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(listenPort, host, () => {
      server.off('error', reject)
      resolve()
    })
  })

  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : listenPort

  return {
    server,
    host,
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections?.()
      }),
  }
}
