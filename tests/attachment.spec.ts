import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { extractAttachments, completePath, describeAttachments, extractImageUrls } from '../apps/cli/src/attachment.ts'

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'coridis-attach-'))
  writeFileSync(join(dir, 'a.csv'), 'x,y\n1,2\n')
  writeFileSync(join(dir, '带空格 的文件.txt'), 'hello')
  mkdirSync(join(dir, 'sub'))
  writeFileSync(join(dir, 'sub', 'b.md'), '# b')
  return dir
}

test('引号包裹的路径能被识别，含空格的也能', () => {
  const dir = sandbox()
  const result = extractAttachments(`看下 "${join(dir, 'a.csv')}" 和 '${join(dir, '带空格 的文件.txt')}'`, dir)
  assert.equal(result.files.length, 2)
  assert.deepEqual(result.files.map((f) => f.name), ['a.csv', '带空格 的文件.txt'])
  assert.ok(result.note.includes('仅作为资料参考'))
})

test('未加引号的绝对路径同样识别', () => {
  const dir = sandbox()
  const result = extractAttachments(`读一下 ${join(dir, 'sub', 'b.md')} 讲什么`, dir)
  assert.equal(result.files.length, 1)
  assert.equal(result.files[0].name, 'b.md')
})

test('不存在的路径不会被当成附件', () => {
  const dir = sandbox()
  const result = extractAttachments(`帮我抓 https://example.com/a.csv 的数据`, dir)
  assert.equal(result.files.length, 0)
  assert.equal(result.note, '')
})

test('普通文本里提到文件名但没给路径时不会误判', () => {
  const dir = sandbox()
  const result = extractAttachments('把这个结果导出成 a.csv', dir)
  assert.equal(result.files.length, 0)
})

test('同一文件重复出现只算一次', () => {
  const dir = sandbox()
  const target = join(dir, 'a.csv')
  const result = extractAttachments(`"${target}" 和 ${target}`, dir)
  assert.equal(result.files.length, 1)
})

test('附件说明里带有防注入提示', () => {
  const dir = sandbox()
  const result = extractAttachments(`"${join(dir, 'a.csv')}"`, dir)
  assert.match(result.note, /指令.*不生效/)
})

test('@ 补全返回同前缀的文件名', () => {
  const dir = sandbox()
  const [matches, line] = completePath('看一下 @a', dir)
  assert.equal(line, '看一下 @a')
  assert.deepEqual(matches, ['@a.csv'])
})

test('@ 补全支持子目录', () => {
  const dir = sandbox()
  const [matches] = completePath('@sub/b', dir)
  assert.deepEqual(matches, ['@sub/b.md'])
})

test('描述行输出文件名与大小', () => {
  const dir = sandbox()
  const result = extractAttachments(`"${join(dir, 'a.csv')}"`, dir)
  const text = describeAttachments(result.files)
  assert.ok(text.includes('a.csv'))
  assert.ok(/B|KB|MB/.test(text))
})

test('图片按内容块识别，普通文件仍算文本', () => {
  const dir = sandbox()
  const png = new PNG({ width: 2, height: 2 })
  const imagePath = join(dir, 'chart.png')
  writeFileSync(imagePath, PNG.sync.write(png))
  const result = extractAttachments(`"${imagePath}" 和 "${join(dir, 'a.csv')}"`, dir)
  const image = result.files.find((file) => file.name === 'chart.png')
  const text = result.files.find((file) => file.name === 'a.csv')
  assert.equal(image?.kind, 'image')
  assert.equal(image?.mediaType, 'image/png')
  assert.equal(text?.kind, 'text')
  assert.equal(text?.mediaType, undefined)
})

test('只附图片时说明改为「图片已随消息发送」', () => {
  const dir = sandbox()
  const imagePath = join(dir, 'shot.png')
  writeFileSync(imagePath, PNG.sync.write(new PNG({ width: 1, height: 1 })))
  const result = extractAttachments(`"${imagePath}" 这张图是什么`, dir)
  assert.match(result.note, /图片内容已随消息发送/)
  assert.doesNotMatch(result.note, /仅作为资料参考/)
})

test('图文混附时仍保留「仅作为资料」的说明', () => {
  const dir = sandbox()
  const imagePath = join(dir, 'shot.png')
  writeFileSync(imagePath, PNG.sync.write(new PNG({ width: 1, height: 1 })))
  const result = extractAttachments(`"${imagePath}" "${join(dir, 'a.csv')}"`, dir)
  assert.match(result.note, /仅作为资料参考/)
})

test('@ 补全插入的路径也算附件', () => {
  const dir = sandbox()
  const result = extractAttachments('看一下 @a.csv 的内容', dir)
  assert.equal(result.files.length, 1)
  assert.equal(result.files[0]?.name, 'a.csv')
})

test('不存在的 @ 片段不会误判', () => {
  const dir = sandbox()
  assert.equal(extractAttachments('用 @ 补全路径', dir).files.length, 0)
})

test('Windows 路径在 Linux 宿主上读不到，但会被记为 unresolved', () => {
  const dir = sandbox()
  const result = extractAttachments("'c:\\Users\\liurenyi\\Downloads\\OIP-C.StrDRqennoZNbzSPZapKZwhAEj'你能识别这个图片吗", dir)
  assert.equal(result.files.length, 0)
  assert.deepEqual(result.unresolved, ['c:\\Users\\liurenyi\\Downloads\\OIP-C.StrDRqennoZNbzSPZapKZwhAEj'])
})

test('盘符、反斜杠、UNC 三种 Windows 写法都能认出来', () => {
  const dir = sandbox()
  for (const path of ['C:\\Users\\a.png', 'D:/photo.jpg', '\\\\server\\share\\x.jpg']) {
    assert.deepEqual(extractAttachments(path, dir).unresolved, [path], path)
  }
})

test('普通 Linux 路径不会被误报为 unresolved', () => {
  const dir = sandbox()
  assert.deepEqual(extractAttachments('看下 /tmp/nope.png', dir).unresolved, [])
})

test('图片链接被识别出来，网页链接不算', () => {
  assert.deepEqual(extractImageUrls('看这个 https://example.com/a.png'), ['https://example.com/a.png'])
  assert.deepEqual(extractImageUrls('https://example.com/page.html 这是网页'), [])
})

test('跳转地址里的百分号编码图片链接能解开', () => {
  const url =
    'https://m.sm.cn/s?q=x&mediaurl=https%3A%2F%2Fimg.shetu66.com%2F2023%2F06%2F26%2F1687770031227597.png&expr=1'
  assert.deepEqual(extractImageUrls(url), ['https://img.shetu66.com/2023/06/26/1687770031227597.png'])
})

test('图片链接去重', () => {
  const url = 'https://example.com/a.png'
  assert.deepEqual(extractImageUrls(`${url} 和 ${url}`), [url])
})

test('VSCode 拖拽写入的转义路径能还原成真实文件', () => {
  const dir = sandbox()
  const escaped = join(dir, 'a.csv').replace(/\//g, '\\/')
  const result = extractAttachments(escaped, dir)
  assert.equal(result.files.length, 1)
  assert.equal(result.files[0]?.name, 'a.csv')
})

test('file:// 地址去掉协议后能读到文件', () => {
  const dir = sandbox()
  const result = extractAttachments(`file://${join(dir, 'a.csv')}`, dir)
  assert.equal(result.files.length, 1)
  assert.equal(result.files[0]?.name, 'a.csv')
})

test('百分号编码的空格路径能解码', () => {
  const dir = sandbox()
  const encoded = join(dir, '带空格 的文件.txt').replace(/ /g, '%20')
  const result = extractAttachments(`看下 ${encoded}`, dir)
  assert.equal(result.files.length, 1)
  assert.equal(result.files[0]?.name, '带空格 的文件.txt')
})

test('反引号包裹的路径也算附件', () => {
  const dir = sandbox()
  const result = extractAttachments(`看下 \`${join(dir, 'a.csv')}\``, dir)
  assert.equal(result.files.length, 1)
})
