import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { historyPath, loadHistory, pruneHistory, saveHistory } from '../apps/cli/src/history.ts'
import type { TurnRecord } from '../apps/cli/src/trace.ts'

const DAY = 24 * 60 * 60 * 1000

function turn(user: string, at: number): TurnRecord & { at: number } {
  return {
    user,
    answer: `回应 ${user}`,
    trace: { steps: 1, tools: [], startedAt: at, endedAt: at + 1000 },
    at,
  }
}

function workspace(): string {
  return mkdtempSync(join(tmpdir(), 'dsh-history-'))
}

test('写完再读，内容与时间顺序都保持', () => {
  const dir = workspace()
  const path = historyPath('.dsh/history/turns.json', dir)
  const now = Date.now()
  saveHistory(path, [turn('第一轮', now - 3000), turn('第二轮', now - 1000)])

  const loaded = loadHistory(path, 7, now)
  assert.deepEqual(
    loaded.map((entry) => entry.user),
    ['第一轮', '第二轮'],
  )
  assert.equal(loaded[1]!.answer, '回应 第二轮')
  rmSync(dir, { recursive: true, force: true })
})

test('只保留时间窗内的条目，跨边界的那条也保留', () => {
  const dir = workspace()
  const path = historyPath('.dsh/history/turns.json', dir)
  const now = Date.now()
  saveHistory(path, [turn('八天前', now - 8 * DAY), turn('六天前', now - 6 * DAY), turn('刚才', now)])

  const loaded = loadHistory(path, 7, now)
  assert.deepEqual(
    loaded.map((entry) => entry.user),
    ['六天前', '刚才'],
  )
  rmSync(dir, { recursive: true, force: true })
})

test('pruneHistory 丢弃窗口外的条目', () => {
  const now = Date.now()
  const kept = pruneHistory([turn('旧', now - 9 * DAY), turn('新', now)], 7, now)
  assert.deepEqual(
    kept.map((entry) => entry.user),
    ['新'],
  )
})

test('文件不存在时返回空历史，不抛错', () => {
  const dir = workspace()
  assert.deepEqual(loadHistory(join(dir, '没有这个文件.json'), 7), [])
  rmSync(dir, { recursive: true, force: true })
})

test('文件损坏时返回空历史，不抛错', () => {
  const dir = workspace()
  const path = join(dir, 'turns.json')
  writeFileSync(path, '{ 这不是 JSON', 'utf8')
  assert.deepEqual(loadHistory(path, 7), [])
  rmSync(dir, { recursive: true, force: true })
})

test('格式版本不认识时按空历史处理', () => {
  const dir = workspace()
  const path = join(dir, 'turns.json')
  writeFileSync(path, JSON.stringify({ format: 99, turns: [turn('未来版本', Date.now())] }), 'utf8')
  assert.deepEqual(loadHistory(path, 7), [])
  rmSync(dir, { recursive: true, force: true })
})

test('缺字段的条目被跳过，其余照常读出', () => {
  const dir = workspace()
  const path = join(dir, 'turns.json')
  const now = Date.now()
  writeFileSync(
    path,
    JSON.stringify({
      format: 1,
      turns: [turn('好条目', now), { user: '缺 at 与 trace' }, null, 42],
    }),
    'utf8',
  )
  const loaded = loadHistory(path, 7, now)
  assert.deepEqual(
    loaded.map((entry) => entry.user),
    ['好条目'],
  )
  rmSync(dir, { recursive: true, force: true })
})

test('目标目录不存在时自动创建', () => {
  const dir = workspace()
  const path = historyPath('a/b/c/turns.json', dir)
  saveHistory(path, [turn('深层目录', Date.now())])
  assert.match(readFileSync(path, 'utf8'), /深层目录/)
  rmSync(dir, { recursive: true, force: true })
})

test('写入失败不抛错，本轮对话照常继续', () => {
  const dir = workspace()
  // 把父路径占成文件，mkdir 必然失败
  writeFileSync(join(dir, 'blocked'), '', 'utf8')
  assert.doesNotThrow(() => saveHistory(join(dir, 'blocked', 'turns.json'), [turn('写不进去', Date.now())]))
  rmSync(dir, { recursive: true, force: true })
})

test('原子写入不留临时文件', () => {
  const dir = workspace()
  const path = historyPath('turns.json', dir)
  saveHistory(path, [turn('一次', Date.now())])
  assert.throws(() => readFileSync(`${path}.tmp`), /ENOENT/)
  rmSync(dir, { recursive: true, force: true })
})
