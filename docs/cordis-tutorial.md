# Cordis 实战教程：构建持续爬取的开发型 Agent

> 基于 `@deepseek-ai/cordis` 4.0.5 · TypeScript · 2026-11-02

## 目录

- [前言](#前言为什么用-cordis-写一个持续爬取的-agent)
- [第 1 章 最小 Cordis 应用](#第-1-章-最小-cordis-应用)
- [第 2 章 Service：把抓取能力封装成服务](#第-2-章-service把抓取能力封装成服务)
- [第 3 章 依赖注入：消费者不关心实现](#第-3-章-依赖注入消费者不关心实现)
- [第 4 章 事件与中间件：给抓取加策略](#第-4-章-事件与中间件给抓取加策略)
- [第 5 章 effect：持续爬取与优雅停止](#第-5-章-effect持续爬取与优雅停止)
- [第 6 章 Tool：把抓取和写代码暴露给模型](#第-6-章-tool把抓取和写代码暴露给模型)
- [第 7 章 Agent Loop：一次 turn 的闭环](#第-7-章-agent-loop一次-turn-的闭环)
- [第 8 章 装配与配置：插件树](#第-8-章-装配与配置插件树)
- [第 9 章 测试：不联网也能验证](#第-9-章-测试不联网也能验证)
- [第 10 章 继续扩展](#第-10-章-继续扩展)
- [附录 A API 速查表](#附录-a-api-速查表)
- [附录 B 目录结构与运行方式](#附录-b-目录结构与运行方式)

## 前言：为什么用 Cordis 写一个持续爬取的 Agent

这份教程不覆盖 Cordis 的全部 API。它围绕一个具体目标展开：做一个能持续抓取网页、并把抓取和写代码能力交给模型的 agent。每章只引入达成目标所必需的概念，并给出可以直接运行的最小示例。

读完后你会理解六件事：插件如何装载与卸载；Service 如何定义能力接缝；inject 如何解耦消费者；事件瀑布如何插入抓取策略；effect 如何管理持续任务；工具与 agent loop 如何形成闭环。

文中的核心示例已在 Node.js 26.13.0 与 tsx 下实际运行验证；Cordis 版本不同时，类型与事件声明可能略有差异。

### 示例约定

- 语言为 TypeScript，运行环境为 Node.js 22.19 及以上。
- 框架使用 `@deepseek-ai/cordis` 4.0.5，配置校验使用 `@deepseek-ai/schemastery`。
- 示例用 tsx 直接运行 TypeScript，不要求先编译。
- 为了突出主线，示例省略了重复的 `import`；每段代码都可以独立补全。

### 准备环境

```bash
pnpm add @deepseek-ai/cordis@4.0.5 @deepseek-ai/schemastery
pnpm add -D tsx typescript @types/node

# 运行任一示例
node --import tsx examples/01-hello.ts
```

### 最终形态

我们要搭的插件树很小，只有五个服务和一组事件。理解这张图，后面的代码就只是逐块填充。

```text
Context
├─ crawler      抓取能力（Service Provider）
├─ crawlQueue   持续抓取队列（Service，effect 驱动）
├─ tools        工具注册表（Service）
├─ model        模型适配器（Service）
├─ agent        最小 Agent 循环（Service，inject 以上能力）
└─ 事件
   └─ crawl/url  抓取中间件（waterfall）
```

---

## 第 1 章 最小 Cordis 应用

Cordis 的最小单位是插件。插件是一个函数、一个类，或一个带 `apply` 方法的对象。它接收上下文 `ctx` 和配置 `config`，在启动时执行；如果返回一个函数，这个函数会在插件卸载时被调用。

`ctx.plugin()` 负责装载插件，返回一个 `fiber`。对 fiber 调用 `dispose()` 会卸载插件、执行所有清理逻辑。`await ctx.plugin()` 会等待依赖与配置就绪。

```ts
import { Context } from '@deepseek-ai/cordis'

function hello(ctx: Context, config: { name: string }) {
  console.log(`你好，${config.name}`)
  return () => console.log('插件已卸载')
}

const ctx = new Context()
const fiber = await ctx.plugin(hello, { name: 'Cordis' })
await fiber.dispose()
```

运行结果是先打印问候语，再打印卸载提示。这里用 `console.log` 是为了让示例零依赖可运行；实际项目应使用 `ctx.logger`，并把日志交给统一的 exporter。

---

## 第 2 章 Service：把抓取能力封装成服务

能力接缝由一个 Service 定义。Cordis 的 Service 是一个类：继承 `Service`，在构造函数里调用 `super(ctx, '名字')`，实例就会注册到 `ctx.名字` 上，并随插件的 fiber 自动注销。

抓取能力适合做成服务，因为超时、UA、响应体上限、重定向这些细节都应该收敛在一处，而不是散落在每个工具里。

```ts
import { Context, Service } from '@deepseek-ai/cordis'

export default class Crawler extends Service {
  constructor(ctx: Context) {
    super(ctx, 'crawler')
  }

  async fetch(url: string): Promise<string> {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
    return res.text()
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    crawler: Crawler
  }
}
```

`declare module` 只是在补类型，让 `ctx.crawler` 在编辑器里可见；运行时注册发生在 `super(ctx, 'crawler')`。其他插件只依赖 `ctx.crawler` 这个形状，不 import `Crawler` 类本身。

### 用配置约束服务

把可调参数交给 `Config`。Cordis 会在插件启动前用标准 schema 校验配置，并填入默认值；配置不合法时插件不会启动。

```ts
import z from '@deepseek-ai/schemastery'

export interface Config {
  timeoutMs?: number
  maxBytes?: number
}

export const Config: z<Config> = z.object({
  timeoutMs: z.number().min(1).default(10_000),
  maxBytes: z.number().min(1).default(1_000_000),
})

export default class Crawler extends Service {
  static Config = Config

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'crawler')
  }

  async fetch(url: string) {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(this.config.timeoutMs!),
    })
    return (await res.text()).slice(0, this.config.maxBytes)
  }
}
```

> **注意**
>
> 配置是契约的一部分。新增配置项时，同时更新 schema、README 和装配文件（`cordis.yml` / `search.yml`）中的默认值，不要只在代码里读环境变量。

---

## 第 3 章 依赖注入：消费者不关心实现

消费者通过 `inject` 声明它需要哪些服务。Cordis 会等到这些服务可用后才启动消费者；服务一旦被替换或卸载，消费者会自动卸载并重新加载。

这样做的价值是可替换：开发时用真实 HTTP 抓取，测试时换成假实现，调用方一行代码都不用改。

```ts
const reporter = {
  inject: ['crawler'],
  apply(ctx: Context) {
    ctx.logger('reporter').info('crawler 已就绪')
  },
}

const ctx = new Context()
await ctx.plugin(Crawler)
await ctx.plugin(reporter)
```

`inject` 也可以写成 `ctx.inject(['crawler'], (ctx) => { ... })` 的简写。数组形式适合无配置的依赖；对象形式可以给依赖传 intercept 配置。

注意启动顺序不由书写顺序决定，而由依赖关系决定。即使先写 `reporter` 再写 `Crawler`，Cordis 也会等 `Crawler` 就绪后再启动 `reporter`。

---

## 第 4 章 事件与中间件：给抓取加策略

去重、限速、`robots.txt`、内容过滤这些策略，不应该塞进 `Crawler.fetch`。它们更适合做成环绕抓取过程的中间件。Cordis 用 `waterfall` 事件表达这种“包住下一步”的语义。

监听器接收原始参数和 `next`。调用 `next()` 表示继续交给下一个监听器或默认实现；不调用 `next()` 就是否决本次抓取。

```ts
declare module '@deepseek-ai/cordis' {
  interface Events {
    'crawl/url'(url: string, next: () => Promise<string>): Promise<string>
  }
}

const seen = new Set<string>()

ctx.on('crawl/url', async (url, next) => {
  if (seen.has(url)) return ''
  seen.add(url)
  return next()
})

const html = await ctx.waterfall(
  'crawl/url',
  url,
  () => ctx.crawler.fetch(url),
)
```

这里用空字符串表示“跳过”。真实系统可以返回结构化的 `Skip` 结果，或抛出一个可识别的业务错误。限速、域名白名单、robots 检查都可以按同样方式各写一个监听器，互不侵入。

---

## 第 5 章 effect：持续爬取与优雅停止

持续任务最怕两件事：重复启动和无法停止。Cordis 的 `ctx.effect()` 把“注册资源”和“释放资源”绑定在一起：effect 体立即执行，返回的 disposer 在插件卸载或重启时自动调用。

下面的队列用 effect 启动一个定时器，负责去重、串行消费。插件被 `dispose` 时，定时器随之停止，不需要额外的全局状态。

```ts
export default class CrawlQueue extends Service {
  static inject = ['crawler']
  private readonly queue: string[] = []
  private readonly seen = new Set<string>()
  private busy = false

  constructor(ctx: Context) {
    super(ctx, 'crawlQueue')
    ctx.effect(() => {
      const timer = setInterval(() => void this.drain(), 1_000)
      return () => clearInterval(timer)
    }, 'crawlQueue.interval')
  }

  enqueue(url: string): boolean {
    if (this.seen.has(url)) return false
    this.seen.add(url)
    this.queue.push(url)
    return true
  }

  private async drain(): Promise<void> {
    if (this.busy) return
    const url = this.queue.shift()
    if (!url) return

    this.busy = true
    try {
      const html = await this.ctx.crawler.fetch(url)
      console.log('crawled', url, html.length)
    } finally {
      this.busy = false
    }
  }
}
```

effect 的第二个参数是诊断标签，出问题时可以通过 `fiber.getEffects()` 看到它。真实系统还应在这里注册失败重试、退避、并发上限和指标上报；它们同样通过 disposer 释放。

> **原则**
>
> 所有跨插件调用的清理逻辑，都应挂在该插件的 effect 或 `ctx.on` 的返回值里。不要在模块级维护全局定时器或全局缓存。

---

## 第 6 章 Tool：把抓取和写代码暴露给模型

模型只能看到工具的名称、描述和参数 schema。工具注册表负责把这些声明收集起来，并在模型请求时提供一致的可见集合。

```ts
export interface Tool {
  name: string
  description: string
  parameters: Record<string, unknown>
  run(input: any): Promise<string>
}

export class Tools extends Service {
  private readonly map = new Map<string, Tool>()

  constructor(ctx: Context) {
    super(ctx, 'tools')
  }

  register(tool: Tool): () => void {
    this.map.set(tool.name, tool)
    return () => this.map.delete(tool.name)
  }

  list(): Tool[] {
    return [...this.map.values()]
  }

  async call(name: string, input: any): Promise<string> {
    const tool = this.map.get(name)
    if (!tool) throw new Error(`未知工具: ${name}`)
    return tool.run(input)
  }
}
```

注册表只做三件事：收集声明、枚举可见工具、按名字执行。权限、超时、审批应该放在外层管线，而不是每个工具里重复实现。

### 两个工具：抓网页、跑代码

抓取工具复用 crawler 服务；执行工具用子进程隔离一次性的代码片段。示例只演示最小形态，生产环境必须加容器、低权限用户、网络白名单和资源配额。

```ts
import { execFile } from 'node:child_process'

export const webFetch: Tool = {
  name: 'web_fetch',
  description: '抓取一个网页并返回 HTML',
  parameters: { url: { type: 'string' } },
  async run({ url }) {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
    return (await res.text()).slice(0, 2_000)
  },
}

export const runCode: Tool = {
  name: 'run_code',
  description: '执行一小段 JavaScript 并返回输出',
  parameters: { code: { type: 'string' } },
  async run({ code }) {
    const { stdout } = await execFile(process.execPath, ['-e', code], {
      timeout: 5_000,
    })
    return stdout.trim()
  },
}
```

> **安全**
>
> `run_code` 能执行任意代码，默认就应视为不可信能力。至少要有超时、输出上限和独立进程；面向真实用户时，改用容器或沙箱执行器。

---

## 第 7 章 Agent Loop：一次 turn 的闭环

一次 turn 从用户输入开始：模型请求、工具调用、工具结果回填，再请求模型，直到模型不再要求工具。一个 step 是一次模型请求加上它发起的工具调用。

下面的循环刻意保持最小：不处理流式帧、不持久化、不做重试。它的价值是把“模型”和“工具”两个接缝接起来，后续所有能力都可以沿这两个接缝扩展。

```ts
interface Model {
  complete(
    messages: { role: string; content: string }[],
    tools: Tool[],
  ): Promise<{
    text?: string
    calls?: { name: string; args: any }[]
  }>
}

export class Agent extends Service {
  static inject = ['tools', 'model']
  private readonly messages: any[] = []

  constructor(ctx: Context) {
    super(ctx, 'agent')
  }

  async run(input: string): Promise<string> {
    this.messages.push({ role: 'user', content: input })

    for (let step = 0; step < 4; step++) {
      const reply = await this.ctx.model.complete(
        this.messages,
        this.ctx.tools.list(),
      )
      if (!reply.calls?.length) return reply.text ?? ''

      for (const call of reply.calls) {
        const result = await this.ctx.tools.call(call.name, call.args)
        this.messages.push({
          role: 'tool',
          name: call.name,
          content: result,
        })
      }
    }
    throw new Error('超过最大步数')
  }
}
```

真实实现要遵守一条不变量：**模型可见即已记录**。发送给模型的每条消息、每个工具结果，都应先写入 session 日志；进程内的流式帧只影响展示，不进入历史。这样任何一次请求都可以从日志重建。

把 `model` 也做成服务后，替换模型只需换一个 provider 插件。Agent 不 import 任何具体模型 SDK，测试时换成确定性的假模型即可。

---

## 第 8 章 装配与配置：插件树

启动器只负责装载插件，不实现业务。依赖关系由 `inject` 决定，装载顺序只影响可读性，不影响正确性。

```ts
import { Context } from '@deepseek-ai/cordis'
import Crawler from './crawler.js'
import { CrawlQueue } from './queue.js'
import { Tools } from './tools.js'
import { Agent } from './agent.js'

const ctx = new Context()

await ctx.plugin(Crawler, { timeoutMs: 15_000 })
await ctx.plugin(Tools)
await ctx.plugin(CrawlQueue)
await ctx.plugin(Agent)
```

当插件变多、需要按环境组合时，把装配搬进配置文件。每一行描述一个插件实例，`id` 用于补丁覆盖，`config` 会经过该插件的 schema 校验。

```yaml
- id: crawler
  name: '@coridis/crawler'
  config:
    timeoutMs: 15000

- id: tools
  name: '@coridis/tools'

- id: crawl-queue
  name: '@coridis/crawl-queue'

- id: agent
  name: '@coridis/agent'
```

生产环境的组合通常分三层：bundle 提供基础行，profile 选择 bundle 并覆盖默认值，用户 patch 再按 `id` 覆盖单行。修改插件时，同时更新这三类位置中受影响的文档和配置，避免运行时行为与文档描述不一致。

---

## 第 9 章 测试：不联网也能验证

Cordis 的依赖注入让测试不需要 mock 框架。用一个假的 crawler 服务替换真实实现，再装载被测插件即可。测试只验证插件之间的协作，不依赖外网。

测试放在 `tests/` 下，文件名以 `.spec.ts` 结尾，使用 `node:test`。辅助脚本不要用这个后缀，避免被测试运行器误收集。

```ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context, Service } from '@deepseek-ai/cordis'

class FakeCrawler extends Service {
  constructor(ctx: Context) {
    super(ctx, 'crawler')
  }
  async fetch(url: string) {
    return `<html>${url}</html>`
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    crawler: FakeCrawler
  }
}

test('中间件能看到抓取结果', async () => {
  const ctx = new Context()
  await ctx.plugin(FakeCrawler)

  const seen: string[] = []
  ctx.on('crawl/url', async (url, next) => {
    seen.push(url)
    return next()
  })

  const html = await ctx.waterfall(
    'crawl/url',
    'https://example.com',
    () => ctx.crawler.fetch('https://example.com'),
  )

  assert.match(html, /example/)
  assert.deepEqual(seen, ['https://example.com'])
})
```

如果同一进程里需要同时保留真实与假实现，可以用 `ctx.isolate('crawler')` 创建独立的服务作用域，把假实现装在子上下文里，不影响父上下文。

---

## 第 10 章 继续扩展

到这里，最小闭环已经成立：抓取有服务、策略有事件、持续任务有 effect、模型有工具、循环有 agent。接下来的工作不是改核心，而是在旁边挂插件。

- **会话持久化**：新增 `session-jsonl` 插件，把 turn/step 事件追加到磁盘，支持恢复与回放。
- **执行沙箱**：把 `run_code` 换成容器执行器，限制 CPU、内存、网络与文件系统。
- **抓取治理**：为 `crawl/url` 增加 `robots.txt`、域名白名单、令牌桶限速、失败退避。
- **可观测性**：注册 logger exporter 与指标插件，记录每次抓取的耗时、状态码与截断情况。
- **检索增强**：抓到的页面写入向量库，新增 `search_docs` 工具，让模型能引用长期积累的资料。
- **多模型**：再写一个 `llm-<provider>` 插件，注册到 `ctx.llm`，Agent 代码保持不变。

判断扩展方式是否正确的标准很简单：新能力是否以插件形式加入，是否通过服务或事件与现有代码交互，是否能在卸载时完全回退。满足这三点，核心就不需要为每个新需求打补丁。

---

## 附录 A API 速查表

| API | 用途 | 备注 |
|---|---|---|
| `new Context()` | 创建根上下文 | 所有插件共享的根 |
| `ctx.plugin(p, cfg)` | 装载插件 | 返回 fiber，可 await |
| `fiber.dispose()` | 卸载插件 | 执行所有 disposer |
| `class X extends Service` | 定义服务 | `super(ctx, 'name')` 注册 |
| `static inject` | 声明依赖 | 服务就绪后才启动 |
| `ctx.effect(fn)` | 注册可回退副作用 | 返回 disposer，随 fiber 释放 |
| `ctx.on(name, fn)` | 监听事件 | 返回移除函数 |
| `ctx.waterfall(name, ...)` | 环绕中间件 | 监听器调用 `next()` 才继续 |
| `static Config` | 配置 schema | 启动前校验并填默认值 |
| `ctx.isolate(name)` | 隔离服务作用域 | 测试替换实现 |

## 附录 B 目录结构与运行方式

如果你把示例按职责拆到文件，可以使用下面的结构。文中的代码片段可以直接放进对应文件。

```text
examples/
├─ 01-hello.ts
├─ 02-crawler.ts
├─ 03-consumer.ts
├─ 04-waterfall.ts
├─ 05-queue.ts
├─ 06-tools.ts
├─ 07-agent.ts
└─ 08-main.ts
```

运行单个示例：

```bash
node --import tsx examples/01-hello.ts
node --import tsx examples/07-agent.ts
```

测试单个文件：

```bash
node --import tsx --test tests/crawl.spec.ts
```

不要默认执行全量测试。持续爬取相关的测试可能包含网络或计时器，应该按文件运行，并把无网络的单元测试与真实抓取的冒烟测试分开。
