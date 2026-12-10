/**
 * 终端图片：格式识别、尺寸读取、半格渲染与读入内容块。
 *
 * 测试用的 PNG/JPEG 由本文件现场生成，不依赖外部素材，也不联网。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'

import {
  decodeImageBytes,
  decodePixels,
  detectImageFormat,
  loadImage,
  loadImageUrl,
  loadImages,
  renderImage,
} from '../apps/cli/src/image.ts'

function pngFile(width: number, height: number, paint: (x: number, y: number) => [number, number, number]) {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4
      const [r, g, b] = paint(x, y)
      png.data[offset] = r
      png.data[offset + 1] = g
      png.data[offset + 2] = b
      png.data[offset + 3] = 255
    }
  }
  return PNG.sync.write(png)
}

const red = (): [number, number, number] => [255, 0, 0]

function sandbox(): string {
  return mkdtempSync(join(tmpdir(), 'coridis-image-'))
}

test('按文件头识别常见图片格式', () => {
  assert.equal(detectImageFormat(pngFile(1, 1, red))?.mediaType, 'image/png')
  const jpg = jpeg.encode({ data: Buffer.alloc(4 * 4 * 4, 200), width: 4, height: 4 }, 80).data
  assert.equal(detectImageFormat(jpg)?.mediaType, 'image/jpeg')
  assert.equal(detectImageFormat(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))?.mediaType, 'image/gif')
  const webp = new Uint8Array(16)
  webp.set([0x52, 0x49, 0x46, 0x46], 0)
  webp.set([0x57, 0x45, 0x42, 0x50], 8)
  assert.equal(detectImageFormat(webp)?.mediaType, 'image/webp')
})

test('纯文本不会被当成图片', () => {
  assert.equal(detectImageFormat(new Uint8Array(Buffer.from('hello world'))), undefined)
})

test('loadImage 读出 base64、类型与尺寸', () => {
  const dir = sandbox()
  const path = join(dir, 'a.png')
  writeFileSync(path, pngFile(6, 4, red))
  const image = loadImage(path)
  assert.equal(image.mediaType, 'image/png')
  assert.equal(image.width, 6)
  assert.equal(image.height, 4)
  assert.equal(Buffer.from(image.data, 'base64').subarray(0, 4).toString('hex'), '89504e47')
})

test('loadImage 对非图片文件给出可读错误', () => {
  const dir = sandbox()
  const path = join(dir, 'note.txt')
  writeFileSync(path, 'not an image')
  assert.throws(() => loadImage(path), /不是可识别的图片格式/)
})

test('decodeImageBytes 与本地读取走同一套校验', () => {
  const image = decodeImageBytes(new Uint8Array(pngFile(3, 2, red)))
  assert.equal(image.mediaType, 'image/png')
  assert.equal(image.width, 3)
  assert.equal(image.height, 2)
  assert.throws(() => decodeImageBytes(new Uint8Array(Buffer.from('nope'))), /不是可识别的图片格式/)
})

test('loadImageUrl 把远端字节读成内容块', async (t) => {
  const bytes = pngFile(4, 3, red)
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'image/png' })
    res.end(bytes)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address() as AddressInfo
  const image = await loadImageUrl(`http://127.0.0.1:${port}/a.png`)
  assert.equal(image.mediaType, 'image/png')
  assert.equal(image.width, 4)
  assert.equal(image.height, 3)
})

test('loadImageUrl 对 404 报错，而不是把错误页当图片', async (t) => {
  const server = createServer((_req, res) => {
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address() as AddressInfo
  await assert.rejects(() => loadImageUrl(`http://127.0.0.1:${port}/missing.png`), /HTTP 404/)
})

test('一张坏图不会拖垮同批的其他图片', () => {
  const dir = sandbox()
  const good = join(dir, 'good.png')
  const bad = join(dir, 'bad.txt')
  writeFileSync(good, pngFile(2, 2, red))
  writeFileSync(bad, 'oops')
  const result = loadImages([good, bad])
  assert.equal(result.parts.length, 1)
  assert.equal(result.parts[0]?.mediaType, 'image/png')
  assert.equal(result.skipped.length, 1)
  assert.equal(result.skipped[0]?.path, bad)
})

test('半格渲染：一个字符承载上下两个像素', () => {
  const pixels = decodePixels(pngFile(2, 2, red))
  assert.ok(pixels)
  const lines = renderImage(pixels, { maxWidth: 10, maxHeight: 10 })
  assert.equal(lines.length, 1)
  // 每列一个 `▀`，前景色是上半格、背景色是下半格
  assert.equal(lines[0]!.split('▀').length - 1, 2)
  assert.match(lines[0]!, /\u001b\[38;2;255;0;0m/)
  assert.match(lines[0]!, /\u001b\[48;2;255;0;0m/)
  assert.ok(lines[0]!.endsWith('\u001b[0m'))
})

test('半格渲染按上限等比缩小，不放大原图', () => {
  const wide = decodePixels(pngFile(200, 100, red))
  assert.ok(wide)
  const shrunk = renderImage(wide, { maxWidth: 20, maxHeight: 40 })
  assert.ok(shrunk.length <= 40)
  assert.equal(shrunk[0]!.split('▀').length - 1, 20)

  const small = decodePixels(pngFile(3, 3, red))
  assert.ok(small)
  const kept = renderImage(small, { maxWidth: 80, maxHeight: 40 })
  assert.equal(kept[0]!.split('▀').length - 1, 3)
})

test('JPEG 能从段头读出尺寸，解码后也能渲染', () => {
  const dir = sandbox()
  const path = join(dir, 'b.jpg')
  const width = 8
  const height = 6
  const raw = Buffer.alloc(width * height * 4, 120)
  writeFileSync(path, jpeg.encode({ data: raw, width, height }, 90).data)
  const image = loadImage(path)
  assert.equal(image.mediaType, 'image/jpeg')
  assert.equal(image.width, width)
  assert.equal(image.height, height)
  assert.ok(decodePixels(Buffer.from(image.data, 'base64')))
})

test('GIF 与 WebP 能发给模型，但暂不支持终端预览', () => {
  const dir = sandbox()
  const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 2, 0, 3, 0, ...new Array(20).fill(0)])
  const path = join(dir, 'c.gif')
  writeFileSync(path, gif)
  const image = loadImage(path)
  assert.equal(image.mediaType, 'image/gif')
  assert.equal(image.width, 2)
  assert.equal(image.height, 3)
  assert.equal(decodePixels(gif), undefined)
})
