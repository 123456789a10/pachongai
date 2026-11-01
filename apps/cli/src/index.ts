/**
 * coridis CLI 入口。
 *
 * 流程：
 * 1. 解析 `--profile`、`--patch`、`--dump-config`、`--message`。
 * 2. 读取 `cordis.yml`，按行动态导入插件并挂到 cordis 根上下文。
 * 3. 把终端输入送入 `ctx.agents`。
 *
 * @module @coridis/cli
 */

import { Context } from '@deepseek-ai/cordis'
import type {} from '@coridis/session'
import type {} from '@coridis/agent-loop'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline/promises'

export interface CliOptions {
  readonly profile: string
  readonly patches: readonly string[]
  readonly dumpConfig: boolean
  readonly message?: string
}

/** 组合文件里的一行插件声明。 */
export interface PluginRow {
  readonly id: string
  readonly name: string
}

/** 解析命令行参数。 */
export function parseArgs(argv: readonly string[]): CliOptions {
  let profile = 'base'
  const patches: string[] = []
  let dumpConfig = false
  let message: string | undefined

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === '--dump-config') dumpConfig = true
    else if (arg === '--profile') profile = argv[++i] ?? profile
    else if (arg.startsWith('--profile=')) profile = arg.slice('--profile='.length)
    else if (arg === '--patch') {
      const value = argv[++i]
      if (value) patches.push(value)
    } else if (arg.startsWith('--patch=')) patches.push(arg.slice('--patch='.length))
    else if (arg === '--message') message = argv[++i]
    else if (arg.startsWith('--message=')) message = arg.slice('--message='.length)
    else if (!arg.startsWith('-') && message === undefined) message = arg
  }

  return { profile, patches, dumpConfig, message }
}

/** 解析 `cordis.yml` 中的插件行（只认 `- id:` 与 `name:` 两列）。 */
export function parseComposition(source: string): PluginRow[] {
  const rows: PluginRow[] = []
  let current: { id?: string; name?: string } = {}
  const flush = (): void => {
    if (current.id && current.name) rows.push({ id: current.id, name: current.name })
    current = {}
  }
  for (const raw of source.split('\n')) {
    const line = raw.replace(/#.*$/, '').trimEnd()
    if (!line.trim()) continue
    const idMatch = /^-\s*id:\s*(.+)$/.exec(line.trim())
    if (idMatch) {
      flush()
      current.id = idMatch[1]!.trim().replace(/^['"]|['"]$/g, '')
      continue
    }
    const nameMatch = /^name:\s*(.+)$/.exec(line.trim())
    if (nameMatch) current.name = nameMatch[1]!.trim().replace(/^['"]|['"]$/g, '')
  }
  flush()
  return rows
}

const HERE = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = resolve(HERE, '../../..')

/** 加载组合、启动插件树并等待退出。 */
export async function main(argv: readonly string[]): Promise<void> {
  const options = parseArgs(argv)
  const compositionPath = resolve(PROJECT_ROOT, 'cordis.yml')
  const rows = parseComposition(await readFile(compositionPath, 'utf8'))

  if (options.dumpConfig) {
    console.log(JSON.stringify({ profile: options.profile, patches: options.patches, plugins: rows }, null, 2))
    return
  }

  const ctx = new Context()
  for (const row of rows) {
    const mod = (await import(row.name)) as { default?: unknown; apply?: unknown }
    const plugin = (mod.default ?? mod.apply ?? mod) as Parameters<Context['plugin']>[0]
    ctx.plugin(plugin, {})
  }

  const session = ctx.sessions.create()
  const message = options.message ?? argv.filter((arg) => !arg.startsWith('-')).at(-1)

  if (message) {
    await ctx.agentLoop.submit(session.id, message)
    const last = [...session.events].reverse().find((event) => event.type === 'assistant/message')
    const data = last?.data as { text?: string } | undefined
    console.log(data?.text ?? '(没有回复)')
    return
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout })
  console.log(`coridis 已就绪，会话 ${session.id}。输入 exit 退出。`)
  for (;;) {
    const line = (await rl.question('> ')).trim()
    if (!line || line === 'exit' || line === 'quit') break
    await ctx.agentLoop.submit(session.id, line)
    const last = [...session.events].reverse().find((event) => event.type === 'assistant/message')
    const data = last?.data as { text?: string } | undefined
    console.log(data?.text ?? '(没有回复)')
  }
  rl.close()
}
