/**
 * `.env` 读取（零依赖）。
 *
 * 只补齐 `process.env` 里没有的键，已存在的环境变量优先——CI 里注入的凭据
 * 不会被仓库里的文件覆盖。
 *
 * 查找顺序：当前工作目录 → 仓库根。找到几个加载几个，同键以先出现者为准。
 *
 * @module @coridis/cli/env
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
/** `apps/cli/src` 往上三层就是仓库根。 */
const REPO_ROOT = resolve(HERE, '../../..')

/** 解析 `.env` 文本；支持注释、空行、引号包裹、值里含 `=`。 */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const at = line.indexOf('=')
    if (at <= 0) continue
    const key = line.slice(0, at).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let value = line.slice(at + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

/** 把找到的 `.env` 合并进 `process.env`，返回实际加载的文件列表。 */
export function loadEnv(cwd: string = process.cwd()): string[] {
  const loaded: string[] = []
  const seen = new Set<string>()

  for (const file of [resolve(cwd, '.env'), resolve(REPO_ROOT, '.env')]) {
    if (seen.has(file)) continue
    seen.add(file)
    if (!existsSync(file)) continue

    let entries: Record<string, string>
    try {
      entries = parseEnv(readFileSync(file, 'utf8'))
    } catch {
      continue
    }
    for (const [key, value] of Object.entries(entries)) {
      if (process.env[key] === undefined && value !== '') process.env[key] = value
    }
    loaded.push(file)
  }

  return loaded
}
