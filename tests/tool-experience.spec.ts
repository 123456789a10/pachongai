import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Tools from '@coridis/tools'
import SystemPrompt from '@coridis/system-prompt'
import FsLocal from '@coridis/fs-local'
import * as ToolExperience from '@coridis/tool-experience'

const signal = new AbortController().signal

function fake(name: string, run: () => Promise<string>) {
  return {
    name,
    description: `${name} 测试工具`,
    parameters: { type: 'object', properties: {} },
    execute: run,
  }
}

async function setup(root: string, config: Record<string, unknown> = {}): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(Tools)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(FsLocal as never, { cwd: root } as never)
  await ctx.plugin(ToolExperience as never, {
    storagePath: join(root, 'experience.json'),
    persist: false,
    ...config,
  } as never)
  return ctx
}

async function call(ctx: Context, name: string, args: unknown = {}): Promise<{ content: string; isError?: boolean }> {
  const [result] = await ctx.tools.execute([{ id: `${name}-${Math.random()}`, name, arguments: args }], { signal })
  return result!
}

test('统计每次调用，并把经验注入系统提示词', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-experience-'))
  try {
    const ctx = await setup(root)
    let fail = false
    ctx.tools.register(
      fake('web_fetch', async () => {
        if (fail) throw new Error('HTTP 404：页面不存在')
        return 'ok'
      }),
    )

    await call(ctx, 'web_fetch', { url: 'https://example.test/a' })
    fail = true
    await call(ctx, 'web_fetch', { url: 'https://example.test/b' })

    const text = ctx.systemPrompt.assemble().text
    assert.match(text, /## 工具经验/)
    assert.match(text, /web_fetch：2 次调用，成功 1 次/)
    assert.match(text, /HTTP 404/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('参数值不进入经验，凭据在写入前脱敏', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-experience-'))
  try {
    const ctx = await setup(root)
    ctx.tools.register(
      fake('login', async () => {
        throw new Error('鉴权失败：sk-secretsecret123456')
      }),
    )

    await call(ctx, 'login', { password: 'hunter2' })
    await call(ctx, 'login', { password: 'hunter2' })

    const text = ctx.systemPrompt.assemble().text
    assert.ok(!text.includes('hunter2'), '参数值不应进入提示词')
    assert.ok(!text.includes('sk-secretsecret123456'), '凭据不应进入提示词')
    assert.match(text, /\[凭据\]/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('重复失败时在工具结果后追加经验提示', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-experience-'))
  try {
    const ctx = await setup(root)
    ctx.tools.register(
      fake('broken', async () => {
        throw new Error('连接超时')
      }),
    )

    const first = await call(ctx, 'broken')
    assert.ok(!first.content.includes('[工具经验]'), '第一次失败没有历史可引用')

    await call(ctx, 'broken')
    const third = await call(ctx, 'broken')
    assert.match(third.content, /\[工具经验\]/)
    assert.match(third.content, /此前 2 次调用中失败 2 次/)
    assert.match(third.content, /连接超时/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('经验段的常见失败只留原因，不带链接与下一步建议', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-experience-'))
  try {
    const ctx = await setup(root)
    ctx.tools.register(
      fake('web_fetch', async () => {
        throw new Error(
          '已跳过：robots.txt 不允许抓取该地址（disallowed，命中规则 /）（来源 https://www.zhihu.com/robots.txt）\n' +
            'https://www.zhihu.com/people/x\n该路径是站点明确声明的不可抓取范围，本工具不会绕过。',
        )
      }),
    )
    await call(ctx, 'web_fetch')
    await call(ctx, 'web_fetch')

    const text = ctx.systemPrompt.assemble().text
    assert.match(text, /常见失败：已跳过：robots\.txt 不允许抓取该地址/)
    assert.doesNotMatch(text, /zhihu\.com/)
    assert.doesNotMatch(text, /本工具不会绕过/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('本次错误与历史高频错误不同类时不追加无关原因', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-experience-'))
  try {
    const ctx = await setup(root)
    let mode = 'robots'
    ctx.tools.register(
      fake('web_fetch', async () => {
        if (mode === 'robots') throw new Error('已跳过：robots.txt 不允许抓取该地址（disallowed）')
        throw new Error('抓取超时：本次 web_fetch 超过 30 秒仍未完成')
      }),
    )

    await call(ctx, 'web_fetch')
    await call(ctx, 'web_fetch')
    mode = 'timeout'
    const third = await call(ctx, 'web_fetch')
    assert.match(third.content, /\[工具经验\]/)
    assert.match(third.content, /本次失败与历史高频错误不同/)
    assert.doesNotMatch(third.content, /robots\.txt 不允许抓取/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('会引用当次结果之前的同类高频错误', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-experience-'))
  try {
    const ctx = await setup(root)
    ctx.tools.register(
      fake('web_fetch', async () => {
        throw new Error('抓取超时：本次 web_fetch 超过 30 秒仍未完成')
      }),
    )

    await call(ctx, 'web_fetch')
    await call(ctx, 'web_fetch')
    const third = await call(ctx, 'web_fetch')
    assert.match(third.content, /同类错误此前出现过 2 次/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('经验写入磁盘，并在新上下文里恢复', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-experience-'))
  try {
    const ctx = await setup(root, { persist: true })
    ctx.tools.register(fake('read', async () => 'content'))
    await call(ctx, 'read', { path: 'a.txt' })
    await call(ctx, 'read', { path: 'a.txt' })

    const file = join(root, 'experience.json')
    let text = ''
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        text = await readFile(file, 'utf8')
        break
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }
    assert.ok(text.includes('read'), '经验文件应包含工具名')

    const restored = await setup(root, { persist: true })
    restored.tools.register(fake('read', async () => 'content'))
    assert.match(restored.systemPrompt.assemble().text, /read：2 次调用/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('已从工具集移除的工具不再出现在经验段', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-experience-'))
  try {
    const ctx = await setup(root, { minCalls: 1 })
    const dispose = ctx.tools.register(fake('gone_tool', async () => 'ok'))
    await call(ctx, 'gone_tool')
    dispose()

    assert.ok(!ctx.systemPrompt.assemble().text.includes('gone_tool'))
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('旧版 .coridis 经验在新文件缺失时一次性迁移', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-experience-'))
  try {
    await mkdir(join(root, '.coridis/experience'), { recursive: true })
    await writeFile(
      join(root, '.coridis/experience/tools.json'),
      JSON.stringify({
        version: 1,
        tools: {
          read: { calls: 3, failures: 1, totalMs: 30, argKeys: {}, errors: {} },
        },
      }),
    )

    const storagePath = join(root, '.dsh/memory/tool-experience.json')
    const ctx = await setup(root, { storagePath, persist: true, minCalls: 1 })
    ctx.tools.register(fake('read', async () => 'ok'))

    assert.match(ctx.systemPrompt.assemble().text, /read：3 次调用/)
    assert.match(await readFile(storagePath, 'utf8'), /"read"/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('maxTools 限制提示词里的工具数量', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coridis-experience-'))
  try {
    const ctx = await setup(root, { maxTools: 1, minCalls: 1 })
    ctx.tools.register(fake('a_tool', async () => 'a'))
    ctx.tools.register(fake('b_tool', async () => 'b'))
    await call(ctx, 'a_tool')
    await call(ctx, 'b_tool')

    const text = ctx.systemPrompt.assemble().text
    assert.match(text, /a_tool/)
    assert.ok(!text.includes('b_tool'), '只保留调用次数最多的一个工具')
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})
