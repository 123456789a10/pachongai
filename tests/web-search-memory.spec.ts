import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { FileSystem, type FsReadOptions, type FsReadResult, type FsStat, type FsTarget } from '@coridis/fs'
import { BackendMemory } from '../packages/web/tool-web-search/src/memory.ts'
import { BackendRanker } from '../packages/web/tool-web-search/src/ranking.ts'

class MemoryFileSystem extends FileSystem {
  readonly files = new Map<string, string>()

  override resolve(path: string): FsTarget {
    return { path }
  }

  override async stat(target: FsTarget): Promise<FsStat | undefined> {
    const text = this.files.get(target.path)
    return text === undefined ? undefined : { type: 'file', size: Buffer.byteLength(text) }
  }

  override async readText(target: FsTarget, _options?: FsReadOptions): Promise<FsReadResult> {
    return { text: this.files.get(target.path) ?? '', truncated: false }
  }

  override async writeText(target: FsTarget, text: string): Promise<void> {
    this.files.set(target.path, text)
  }
}

const PATH = '.dsh/memory/search-backends.json'

function newFs(): MemoryFileSystem {
  return new MemoryFileSystem(new Context())
}

test('后端经验写入 .dsh，并在新实例中恢复', async () => {
  const fs = newFs()
  const first = new BackendRanker()
  first.record({ backend: 'a', ok: true, quality: 0, ms: 10 })
  first.record({ backend: 'b', ok: true, quality: 1, ms: 20 })

  await (await BackendMemory.open(fs, PATH, first)).save()

  const text = fs.files.get(PATH)
  assert.ok(text)
  assert.match(text, /"version": 1/)
  assert.ok(!text.includes('query'), '不应保存检索词')
  assert.ok(!text.includes('sk-'), '不应保存凭据')

  const second = new BackendRanker()
  await BackendMemory.open(fs, PATH, second)
  assert.deepEqual(
    second.order([{ id: 'a' }, { id: 'b' }]).map((backend) => backend.id),
    ['b', 'a'],
  )
})

test('文件损坏时从冷启动开始，不阻断检索', async () => {
  const fs = newFs()
  fs.files.set(PATH, '{not json')

  const ranker = new BackendRanker()
  await BackendMemory.open(fs, PATH, ranker)
  assert.equal(ranker.score('a'), 0.5)
})

test('未知版本只读不写，避免覆盖新格式', async () => {
  const fs = newFs()
  const newer = '{"version":2,"backends":{"a":{"quality":1,"calls":1,"failures":0,"totalMs":1,"lastAt":1}}}'
  fs.files.set(PATH, newer)

  const ranker = new BackendRanker()
  const memory = await BackendMemory.open(fs, PATH, ranker)
  await memory.save()

  assert.equal(fs.files.get(PATH), newer)
  assert.equal(ranker.score('a'), 0.5)
})

test('失败次数参与持久化，恢复后仍按成功率排序', async () => {
  const fs = newFs()
  const first = new BackendRanker()
  first.record({ backend: 'a', ok: true, quality: 1, ms: 10 })
  first.record({ backend: 'a', ok: false, quality: 0, ms: 10 })
  first.record({ backend: 'b', ok: true, quality: 0.8, ms: 10 })
  await (await BackendMemory.open(fs, PATH, first)).save()

  const second = new BackendRanker()
  await BackendMemory.open(fs, PATH, second)
  assert.equal(second.score('a'), 0.5)
  assert.deepEqual(
    second.order([{ id: 'a' }, { id: 'b' }]).map((backend) => backend.id),
    ['b', 'a'],
  )
})
