/**
 * coridis CLI 入口。
 *
 * 组合顺序：bundle 的 patch 行 → profile（根 cordis.yml）→ 用户 `--patch` 覆盖层，
 * 同 id 整行替换，新 id 追加。`--dump-config` 打印合并后的结果。
 *
 * @module @coridis/cli
 */

import { Context } from '@deepseek-ai/cordis'
import type {} from '@coridis/session'
import type {} from '@coridis/agent-loop'
import type {} from '@coridis/llm'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { completePath, describeAttachments, extractAttachments } from './attachment.js'
import { loadEnv } from './env.js'
import {
  attachmentNote,
  dim,
  failureMark,
  frameBottom,
  frameTop,
  hint,
  promptMark,
  renderBanner,
  replyMark,
} from './theme.js'

export interface CliOptions {
  /** `chat` 进交互，`prompt` 单次执行后退出。 */
  readonly command: 'chat' | 'prompt'
  readonly profile: string
  readonly patches: readonly string[]
  readonly dumpConfig: boolean
  readonly help: boolean
  /** prompt 待执行的任务，或 chat 的首轮消息。 */
  readonly message?: string
}

/** 组合文件里的一行插件声明。 */
export interface PluginRow {
  readonly id: string
  readonly name: string
  readonly config?: Record<string, unknown>
}

const HERE = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = resolve(HERE, '../../..')

function unquote(raw: string): string {
  return raw.trim().replace(/^['"]|['"]$/g, '')
}

function parseScalar(raw: string): unknown {
  const text = raw.trim()
  if (/^'.*'$/.test(text) || /^".*"$/.test(text)) return unquote(text)
  if (text === 'true') return true
  if (text === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text)
  return text
}

/** 解析 `- id/name/config` 形式的行；只认这三种键，其余忽略。 */
export function parseRows(source: string): PluginRow[] {
  const rows: PluginRow[] = []
  let current: { id?: string; name?: string; config?: Record<string, unknown> } | null = null
  let inConfig = false

  const flush = (): void => {
    if (current?.id && current.name) rows.push(current as PluginRow)
    current = null
    inConfig = false
  }

  for (const rawLine of source.split('\n')) {
    const line = rawLine.replace(/#.*$/, '')
    if (!line.trim()) continue
    const text = line.trim()

    if (text.startsWith('- id:')) {
      flush()
      current = { id: unquote(text.slice('- id:'.length)) }
      continue
    }
    if (!current) continue
    if (text.startsWith('name:')) {
      current.name = unquote(text.slice('name:'.length))
      inConfig = false
      continue
    }
    if (text === 'config:') {
      current.config = {}
      inConfig = true
      continue
    }
    if (inConfig && current.config && text.includes(':')) {
      const at = text.indexOf(':')
      current.config[text.slice(0, at).trim()] = parseScalar(text.slice(at + 1))
    }
  }
  flush()
  return rows
}

/** 同 id 覆盖，新 id 追加，保持首次出现的顺序。 */
export function mergeRows(base: readonly PluginRow[], overlay: readonly PluginRow[]): PluginRow[] {
  const table = new Map<string, PluginRow>()
  for (const row of [...base, ...overlay]) table.set(row.id, row)
  return [...table.values()]
}

/** 解析命令行参数。 */
export function parseArgs(argv: readonly string[]): CliOptions {
  let profile = 'base'
  const patches: string[] = []
  let dumpConfig = false
  let help = false
  let message: string | undefined
  const positional: string[] = []

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === '--dump-config') dumpConfig = true
    else if (arg === '--help' || arg === '-h') help = true
    else if (arg === '--profile') profile = argv[++i] ?? profile
    else if (arg.startsWith('--profile=')) profile = arg.slice('--profile='.length)
    else if (arg === '--patch') {
      const value = argv[++i]
      if (value) patches.push(value)
    } else if (arg.startsWith('--patch=')) patches.push(arg.slice('--patch='.length))
    else if (arg === '--message') message = argv[++i]
    else if (arg.startsWith('--message=')) message = arg.slice('--message='.length)
    else if (!arg.startsWith('-')) positional.push(arg)
  }

  let command: 'chat' | 'prompt' = 'chat'
  if (positional[0] === 'prompt') {
    command = 'prompt'
    const rest = positional.slice(1).join(' ').trim()
    if (rest) message = rest
  } else if (positional[0] === 'chat') {
    const rest = positional.slice(1).join(' ').trim()
    if (rest) message = rest
  } else if (positional.length > 0) {
    // 兼容旧用法：`dsh "一句话"` 等价于 `dsh prompt "一句话"`
    command = 'prompt'
    message ??= positional.join(' ')
  }

  return { command, profile, patches, dumpConfig, help, message }
}

/** 按 bundle → profile → 用户 patch 的顺序叠加组合行。 */
export async function compose(profile: string, patches: readonly string[]): Promise<PluginRow[]> {
  const bundlePath = resolve(PROJECT_ROOT, 'packages/bundle/base/cordis.patch.yml')
  const profilePath = resolve(PROJECT_ROOT, 'cordis.yml')

  let rows: PluginRow[] = []
  if (existsSync(bundlePath)) {
    rows = mergeRows(rows, parseRows(await readFile(bundlePath, 'utf8')))
  }
  if (existsSync(profilePath)) {
    rows = mergeRows(rows, parseRows(await readFile(profilePath, 'utf8')))
  }
  for (const patch of patches) {
    rows = mergeRows(rows, parseRows(await readFile(resolve(PROJECT_ROOT, patch), 'utf8')))
  }
  void profile
  return rows
}

/** 打印用法。 */
export function printUsage(): void {
  console.log(`dsh —— 插件式采集 agent

用法：
  dsh                        进入交互式聊天
  dsh prompt "任务描述"       单次执行，打印结果后退出
  dsh --dump-config          打印合并后的插件装配
  dsh --help                 显示本帮助

选项：
  --profile <名字>            使用指定 profile（默认 base）
  --patch <文件>              追加一个覆盖层，可重复

交互模式：
  文件可直接拖入终端，或用 @ 补全路径；Ctrl-C 取消当前任务。`)
}

/** 解析 `/model <provider> <model>`；不完整时返回 undefined。 */
export function parseModelCommand(input: string): { provider: string; model: string } | undefined {
  const parts = input.trim().split(/\s+/)
  if (parts[0] !== '/model') return undefined
  const provider = parts[1]
  const model = parts[2]
  if (!provider || !model) return undefined
  return { provider, model }
}

/** 加载组合、启动插件树并等待退出。 */
export async function main(argv: readonly string[]): Promise<void> {
  loadEnv()
  const options = parseArgs(argv)
  if (options.help) {
    printUsage()
    return
  }
  if (options.command === 'prompt' && !options.message) {
    console.error('缺少任务内容。用法：dsh prompt "你要做的事"')
    process.exitCode = 2
    return
  }

  const rows = await compose(options.profile, options.patches)

  if (options.dumpConfig) {
    console.log(JSON.stringify({ profile: options.profile, patches: options.patches, plugins: rows }, null, 2))
    return
  }

  const ctx = new Context()
  for (const row of rows) {
    const mod = (await import(row.name)) as { default?: unknown; apply?: unknown }
    // 函数式插件必须整模块传入：cordis 要从模块上读 name / inject，
    // 只取 apply 会丢掉依赖声明，导致不等依赖就绪就执行。
    const plugin = (mod.default ?? mod) as Parameters<Context['plugin']>[0]
    await ctx.plugin(plugin, row.config ?? {})
  }

  const session = ctx.sessions.create()
  const message = options.message

  // Ctrl-C 先取消当前 turn，再按一次才退出（PRD FR-062：人工终止）
  let interrupted = false
  process.on('SIGINT', () => {
    const agent = ctx.agents.findBySession(session.id)
    if (agent && !interrupted) {
      interrupted = true
      agent.cancel()
      console.log('\n[已取消当前任务，再按一次 Ctrl-C 退出]')
      return
    }
    console.log('\n已退出。')
    process.exit(130)
  })

  const reply = async (text: string): Promise<string> => {
    interrupted = false
    const { files, note } = extractAttachments(text, process.cwd())
    if (files.length > 0) console.log(attachmentNote(describeAttachments(files)))
    await ctx.agentLoop.submit(session.id, note ? `${note}\n\n${text}` : text)
    const last = [...session.events].reverse().find((event) => event.type === 'assistant/message')
    return ((last?.data as { text?: string } | undefined)?.text ?? '').trim() || '(没有回复)'
  }

  // 单次执行：跑完即退，供脚本与 CI 使用
  if (options.command === 'prompt') {
    const result = await reply(message ?? '').catch((error: Error) => `[失败] ${error.message}`)
    console.log(result)
    return
  }

  // 交互模式下带了首轮消息：先答一条，再进循环
  if (message) {
    console.log(await reply(message).catch((error: Error) => `[失败] ${error.message}`))
  }

  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    completer: (line: string) => completePath(line, process.cwd()),
  })
  console.log(renderBanner())
  console.log(`  ${dim(`会话 ${session.id.slice(0, 8)} · exit 退出`)}`)
  console.log('')
  for (;;) {
    console.log(frameTop())
    // question 在 stdin 已经关闭时不会返回；与 close 事件竞争，读完了就退出
    const input = await Promise.race([
      rl.question(promptMark()).catch(() => null),
      new Promise<null>((resolve) => rl.once('close', () => resolve(null))),
    ])
    process.stdout.write('\r')
    console.log(frameBottom())
    if (input === null) break
    const line = input.trim()

    if (!line) continue
    if (line === 'exit' || line === 'quit' || line === '/exit' || line === '/quit') break

    if (line.startsWith('/')) {
      const model = parseModelCommand(line)
      if (line.split(/\s+/)[0] === '/help') {
        console.log(hint('命令：/model 查看或切换模型 · /exit 退出 · Ctrl+C 取消当前任务'))
        continue
      }
      if (line.split(/\s+/)[0] === '/model') {
        const providers = ctx.llm.listAdapters()
        if (!model) {
          const agent = ctx.agents.findBySession(session.id)
          console.log(hint(`可用 provider：${providers.join('、') || '(无)'}`))
          if (agent) console.log(hint(`当前：${agent.provider} / ${agent.model}`))
          console.log(hint('切换：/model <provider> <model>'))
          continue
        }
        if (!providers.includes(model.provider)) {
          console.log(failureMark(`没有 provider ${model.provider}，可用：${providers.join('、')}`))
          continue
        }
        const existing = ctx.agents.findBySession(session.id)
        if (existing) existing.setModel(model.provider, model.model)
        else await ctx.agents.create({ sessionId: session.id, provider: model.provider, model: model.model })
        console.log(hint(`已切换到 ${model.provider} / ${model.model}`))
        continue
      }
      console.log(hint('未知命令，输入 /help 查看'))
      continue
    }
    const answer = await reply(line).catch((error: Error) => failureMark(error.message))
    console.log(`${replyMark()} ${answer}`)
    console.log('')
  }
  rl.close()
}
