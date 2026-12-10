/**
 * 终端里的图片：读成模型可用的内容块，并把像素画成半格色块。
 *
 * 输入侧按魔数识别格式，只接受模型与终端都能处理的那几种；输出侧不依赖
 * chafa / viu 这类外部渲染器，直接用 `▀` 的上下两个半格拼出 2× 纵向分辨率。
 *
 * @module @coridis/cli/image
 */

import { readFileSync } from 'node:fs'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import type { LlmImagePart } from '@coridis/llm'

export interface ImageFormat {
  readonly mediaType: string
  /** 模型与解码器都只认这三种，不靠扩展名判断。 */
  readonly kind: 'png' | 'jpeg' | 'gif' | 'webp'
}

export interface LoadedImage {
  readonly mediaType: string
  /** base64，不含 `data:` 前缀。 */
  readonly data: string
  readonly width: number
  readonly height: number
}

const MAX_BYTES = 20 * 1024 * 1024

/** 按文件头识别格式；不是图片时返回 undefined。 */
export function detectImageFormat(bytes: Uint8Array): ImageFormat | undefined {
  const at = (offset: number): number => bytes[offset] ?? -1
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) {
    return { mediaType: 'image/png', kind: 'png' }
  }
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) {
    return { mediaType: 'image/jpeg', kind: 'jpeg' }
  }
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46) {
    return { mediaType: 'image/gif', kind: 'gif' }
  }
  if (
    at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 &&
    at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50
  ) {
    return { mediaType: 'image/webp', kind: 'webp' }
  }
  return undefined
}

/** PNG 的宽高在 IHDR 里，偏移固定；读不到时返回 undefined。 */
function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 24) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

/** GIF 的逻辑屏幕尺寸是 6 字节小端。 */
function gifSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 10) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: view.getUint16(6, true), height: view.getUint16(8, true) }
}

/** JPEG 的宽高在 SOF 段里；顺序扫描段头，不必整张解码。 */
function jpegSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1
      continue
    }
    const marker = bytes[offset + 1] ?? 0
    // SOF0–SOF15 中除 DHT(C4)、JPG(C8)、DAC(CC) 外都带尺寸
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) }
    }
    const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset + 2)
    if (length < 2) return undefined
    offset += 2 + length
  }
  return undefined
}

function readSize(bytes: Uint8Array, format: ImageFormat): { width: number; height: number } {
  const size =
    format.kind === 'png' ? pngSize(bytes)
    : format.kind === 'gif' ? gifSize(bytes)
    : format.kind === 'jpeg' ? jpegSize(bytes)
    : undefined
  return size ?? { width: 0, height: 0 }
}

/**
 * 读一张本地图片。不是受支持的格式或体积过大时抛错，由调用方转成一行提示。
 */
export function loadImage(path: string): LoadedImage {
  const bytes = readFileSync(path)
  return decodeImageBytes(bytes)
}

/** 把图片字节转成内容块；本地文件与远端下载共用这一段校验。 */
export function decodeImageBytes(bytes: Uint8Array): LoadedImage {
  if (bytes.byteLength > MAX_BYTES) {
    throw new Error(`图片超过 ${MAX_BYTES / 1024 / 1024} MB，未发送`)
  }
  const format = detectImageFormat(bytes)
  if (!format) throw new Error('不是可识别的图片格式（支持 PNG、JPEG、GIF、WebP）')
  const { width, height } = readSize(bytes, format)
  return { mediaType: format.mediaType, data: Buffer.from(bytes).toString('base64'), width, height }
}

/**
 * 从网络地址取图片。终端跑在服务器上时，用户电脑里的图片到不了这里，
 * 但一张公开的图片链接可以——这是「给我看这张图」在远端环境里唯一可行的入口。
 */
export async function loadImageUrl(url: string, signal?: AbortSignal): Promise<LoadedImage> {
  const response = await fetch(url, {
    signal: signal ?? AbortSignal.timeout(20_000),
    headers: { accept: 'image/png,image/jpeg,image/gif,image/webp,image/*' },
  })
  if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  return decodeImageBytes(bytes)
}

/** 解码成 RGBA 像素；终端渲染需要。GIF/WebP 只读首帧，暂不支持。 */
export function decodePixels(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array } | undefined {
  const format = detectImageFormat(bytes)
  if (!format) return undefined
  try {
    if (format.kind === 'png') {
      const png = PNG.sync.read(Buffer.from(bytes))
      return { width: png.width, height: png.height, rgba: new Uint8Array(png.data) }
    }
    if (format.kind === 'jpeg') {
      const image = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true })
      return { width: image.width, height: image.height, rgba: image.data }
    }
  } catch {
    return undefined
  }
  return undefined
}

function foreground(r: number, g: number, b: number): string {
  return `\u001b[38;2;${r};${g};${b}m`
}

function background(r: number, g: number, b: number): string {
  return `\u001b[48;2;${r};${g};${b}m`
}

export interface RenderOptions {
  /** 输出列数上限；行数按图片比例与半格换算。 */
  readonly maxWidth?: number
  /** 输出行数上限。 */
  readonly maxHeight?: number
}

/**
 * 把像素画成 ANSI 色块：每个字符用 `▀`，上半格取前景色、下半格取背景色，
 * 于是 1 列 × 1 行承载 2 个像素。宽高按最近邻缩放，不引入平滑带来的糊边。
 */
export function renderImage(
  pixels: { width: number; height: number; rgba: Uint8Array },
  options: RenderOptions = {},
): string[] {
  const maxWidth = Math.max(1, options.maxWidth ?? 80)
  const maxHeight = Math.max(1, options.maxHeight ?? 40)
  if (pixels.width <= 0 || pixels.height <= 0) return []

  // 字符的宽高比约 1:2，按半格算一行等于 2 像素高
  const scale = Math.min(maxWidth / pixels.width, (maxHeight * 2) / pixels.height, 1)
  const width = Math.max(1, Math.round(pixels.width * scale))
  const rows = Math.max(1, Math.round((pixels.height * scale) / 2))
  const pixel = (x: number, y: number): [number, number, number] => {
    const sx = Math.min(pixels.width - 1, Math.floor((x * pixels.width) / width))
    const sy = Math.min(pixels.height - 1, Math.floor((y * pixels.height) / (rows * 2)))
    const offset = (sy * pixels.width + sx) * 4
    return [pixels.rgba[offset] ?? 0, pixels.rgba[offset + 1] ?? 0, pixels.rgba[offset + 2] ?? 0]
  }

  const lines: string[] = []
  for (let row = 0; row < rows; row += 1) {
    let line = ''
    let lastTop = ''
    let lastBottom = ''
    for (let column = 0; column < width; column += 1) {
      const [tr, tg, tb] = pixel(column, row * 2)
      const [br, bg, bb] = pixel(column, row * 2 + 1)
      const top = foreground(tr, tg, tb)
      const bottom = background(br, bg, bb)
      // 同色横向连续时不必重复写转义，宽图能省掉大半字节
      if (top !== lastTop) line += top
      if (bottom !== lastBottom) line += bottom
      lastTop = top
      lastBottom = bottom
      line += '▀'
    }
    lines.push(`${line}\u001b[0m`)
  }
  return lines
}

/** 读文件并直接渲染；解码失败时返回 undefined，让调用方退回文字说明。 */
export function renderImageFile(path: string, options: RenderOptions = {}): string[] | undefined {
  const pixels = decodePixels(readFileSync(path))
  if (!pixels) return undefined
  return renderImage(pixels, options)
}

export interface LoadedImages {
  readonly parts: readonly LlmImagePart[]
  /** 读不了的图片与原因；调用方打印一行提示，不中断整轮。 */
  readonly skipped: readonly { path: string; reason: string }[]
}

/**
 * 把图片路径读成内容块。单张失败只跳过：一张坏图不该让整轮对话发不出去。
 */
export function loadImages(paths: readonly string[]): LoadedImages {
  const parts: LlmImagePart[] = []
  const skipped: { path: string; reason: string }[] = []
  for (const path of paths) {
    try {
      const image = loadImage(path)
      parts.push({ type: 'image', mediaType: image.mediaType, data: image.data })
    } catch (error) {
      skipped.push({ path, reason: (error as Error).message })
    }
  }
  return { parts, skipped }
}

/** 与 `loadImages` 同构，只是来源换成网络地址。 */
export async function loadImageUrls(
  urls: readonly string[],
  signal?: AbortSignal,
): Promise<{ parts: readonly LlmImagePart[]; skipped: readonly { path: string; reason: string }[] }> {
  const parts: LlmImagePart[] = []
  const skipped: { path: string; reason: string }[] = []
  for (const url of urls) {
    try {
      const image = await loadImageUrl(url, signal)
      parts.push({ type: 'image', mediaType: image.mediaType, data: image.data })
    } catch (error) {
      skipped.push({ path: url, reason: (error as Error).message })
    }
  }
  return { parts, skipped }
}
