/**
 * 对话历史的本地持久化：按时间窗口保留最近若干天的轮次记录。
 *
 * 历史原本只在进程内，重启即丢。这里把它写进启动目录下的单个 JSON 文件，
 * 每次启动读回时间窗内的记录，因此关掉终端再打开仍能 `/history`。
 *
 * 写盘是最小副作用：失败只影响持久化，不影响当前这一轮对话，因此读写都不抛错。
 *
 * @module @coridis/cli/history
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { TurnRecord } from './trace.js'

/** 当前文件格式版本；升级时旧文件按空处理。 */
const FORMAT = 1

interface StoredFile {
  readonly format: number
  readonly turns: readonly (TurnRecord & { readonly at: number })[]
}

/** 轮次记录加上其发生的时刻。 */
export type HistoryEntry = TurnRecord & { readonly at: number }

function looksLikeTurn(value: unknown): value is HistoryEntry {
  if (typeof value !== 'object' || value === null) return false
  const turn = value as Partial<HistoryEntry>
  return (
    typeof turn.at === 'number' &&
    typeof turn.user === 'string' &&
    typeof turn.answer === 'string' &&
    typeof turn.trace === 'object' &&
    turn.trace !== null
  )
}

/**
 * 读取时间窗内的历史，按时间升序返回。
 *
 * 坏文件、旧格式、缺少字段的条目都跳过而不是抛错：历史是便利功能，
 * 不该因为它损坏而让启动失败。
 */
export function loadHistory(path: string, days: number, now = Date.now()): HistoryEntry[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return []
  }
  if (typeof parsed !== 'object' || parsed === null) return []
  const file = parsed as Partial<StoredFile>
  if (file.format !== FORMAT || !Array.isArray(file.turns)) return []

  const cutoff = now - days * 24 * 60 * 60 * 1000
  return file.turns
    .filter(looksLikeTurn)
    .filter((turn) => turn.at >= cutoff && turn.at <= now)
    .sort((a, b) => a.at - b.at)
}

/** 把超出时间窗的条目丢掉，返回应写回的内容。 */
export function pruneHistory(turns: readonly HistoryEntry[], days: number, now = Date.now()): HistoryEntry[] {
  const cutoff = now - days * 24 * 60 * 60 * 1000
  return turns.filter((turn) => turn.at >= cutoff && turn.at <= now)
}

/**
 * 原子写入：先写同目录的临时文件再改名，避免进程在写一半时被杀留下半个 JSON。
 */
export function saveHistory(path: string, turns: readonly HistoryEntry[]): void {
  const file: StoredFile = { format: FORMAT, turns }
  try {
    mkdirSync(dirname(path), { recursive: true })
    const temp = `${path}.tmp`
    writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`, 'utf8')
    renameSync(temp, path)
  } catch {
    // 只读目录、磁盘满等场景：本轮照常进行，历史下次再写。
  }
}

/** 把启动目录下的相对路径解析成绝对路径。 */
export function historyPath(storagePath: string, cwd = process.cwd()): string {
  return resolve(cwd, storagePath)
}
