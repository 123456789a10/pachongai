# coridis 架构

本文记录骨架的设计约束。实现时如果与本文冲突，先改本文，再改代码。

## 1. 设计原则

### 一切皆插件

Cordis 的插件是一个 `apply(ctx, config)` 函数，或一个 `Service` 子类。插件向共享
context 贡献服务、类型化事件与可回退的副作用。没有需要打补丁的特权核心：
扩展 dsh 的方式是在旁边挂一个插件，coridis 也一样。

### 能力接缝必须三角齐全

一个能力接缝由三部分组成：

- **Service Definition**：声明接口与 `ctx.<key>`，不提供实现。例如 `ctx.fs`。
- **Service Provider**：实现接口并注册到服务。例如 `fs-local`。
- **Consumer**：使用服务，通常是模型可见工具。例如 `tool-fs`。

一个包可以兼任多个角色，但单独一个角色不构成接缝。新增能力时先设计三者，
而不是把逻辑塞进 agent loop。

### 注册即效应

工具、提示词段、适配器、provider、事件监听都必须通过 `ctx.effect()` 或 `ctx.on()`
安装。注册函数返回 disposer，插件卸载时按相反顺序回退。禁止在模块级维护全局可变表。

### 模型可见 ⇔ 已记录

进入模型请求的每条输入（系统提示词、用户消息、工具结果、运行时上下文）都必须先
成为 session 事件。进程内流式帧只影响展示，不进入历史；任一请求都能从日志重建。

用户消息有两种形态：纯文本是字符串，图文混排是内容块数组
（`{type:'text'}` 与 `{type:'image', mediaType, data}`，`data` 为不带前缀的 base64）。
`user/message` 事件同时记下 `text`（供日志与界面显示）与 `parts`（供 `messages()`
原样重建），适配器再各自投影成 `image/base64` 或 `image_url` data URL。
助手回复与工具结果始终是字符串，只有用户消息会带图片。

## 2. 运行时对象图

```text
                    ┌──────────────────┐
                    │   @coridis/cli   │
                    └────────┬─────────┘
                             │ 读取 cordis.yml / web.yml
                    ┌────────▼─────────┐
                    │  Cordis Loader   │
                    └────────┬─────────┘
     ┌───────────────────────┼────────────────────────────┐
     │                       │                            │
 core services          capability seams                   consumers
 sessions               llm   (anthropic / doubao)         tool-fs         tool-export
 systemPrompt           fs    (local)                      tool-web        tool-html
 tools                  web   (deepseek / chrome / search) tool-web-search tool-paginate
 agents                 html  (cheerio)                    crawl-planner   tool-sitemap
 agentLoop              robots (RFC 9309)                  event-bridge（观测）
                                                           tool-experience（记忆）
                                                           llm-retry（策略）
                                                           llm-continue（策略）
                                                           task-budget（策略）
     ▲
     └────── 读取上面五类服务
```

`agent-loop` 是唯一同时依赖多个服务的驱动；它不实现工具、模型或文件 I/O，
只负责时序、状态与事件提交。`event-bridge` 不提供任何服务，只订阅事件；
`tool-experience` 同样不提供服务，它通过 `tools/execute` 与提示词段把历史调用
变成下一次请求的上下文；`llm-retry` 也不提供服务，只包在 `llm/stream` 外面加一层
有上限的重试；`llm-continue` 同在 `llm/stream` 上，撞到输出上限时续写；`task-budget`
同理，只在 `agent/status`、提示词段与 `tools/execute` 上做时限约束。

`web` 的搜索 provider 现有 DeepSeek Search、Serper 与 Tavily，`tool-web-search`
在运行时按历史表现排序这些后端，并把成功/失败经验写入
`.dsh/memory/search-backends.json`；抓取 provider 有 DeepSeek Fetch 与无头 Chrome，
由 `fetchProvider` 选定。`web` 只负责注册与选择，本身不参与编排。

无头 Chrome 用 `--dump-dom` 导出渲染后的 DOM，同时必须带 `--timeout`：
`--virtual-time-budget` 只限制虚拟时间，页面持续发请求时真实时间会一直不收敛，
进程不退，工具侧只会看到空结果。实测新浪首页在无超时时 60 秒吐 0 字节，
加上 15 秒导航超时后 16 秒返回 381 KB；正常页面不受影响（中新网 9.4s → 5.2s，
豆瓣 4.6s → 4.1s）。

## 3. Turn / Step 流程

- **step**：一次模型请求 + 它发起的工具调用。
- **turn**：零或多个 step；从认领第一条输入开始，到不再欠任何工作时结束。

```text
turn/start
  认领下一条输入
  组装提示词段 + 本轮工具 schema
  step/start
  llm/stream（瀑布）
    每收到一片 text-delta：累积
    event-bridge 在外层转发 llm/delta
  提交 assistant/message（完整文本与 toolCalls）
  若本步有 toolCalls：
    对每条：tools/pre-execute → tools/execute → tools/post-execute
             event-bridge 成对推导 obs/tool-start 与 obs/tool-end
             提交 tool/result
    回到 step/start
  step/end
turn/end
```

`cancel()` 会 abort 当前的 AbortController，正在进行的请求与工具都会中断，
turn 以失败结束。

内核的 `LoopAgent.send()` 把每轮串在同一条 promise 链上，且失败后不重置它：
某轮一旦抛出（取消或网络失败），该会话的句柄永久停在失败态，后续 `submit`
只会重放旧异常，不再发起请求。内核只读，启动器因此在下一次提交前把失败句柄
移出 `AgentRegistry`，让 `submit` 为同一会话新建句柄；历史保存在 session 日志里，
新句柄不丢上下文。见 `docs/cli-output.md` 的「取消与续接」。

## 4. 事件域

| 域 | 事件 | 用途 |
|---|---|---|
| Session 事件 | `turn/start`、`user/message`、`step/start`、`assistant/message`、`tool/result`、`step/end`、`turn/end` | 持久事实，写入日志，可重放 |
| Agent 事件 | `agent/created`、`agent/status` | 观察进行中的工作，供界面显示 |
| Capability 事件 | `tools/change`、`tools/pre-execute`、`tools/execute`、`tools/post-execute`、`task/progress`、`llm/stream`、`llm/adapters-updated`、`llm/retry` | 给接缝附加策略与适配器 |
| 观测事件 | `llm/delta`、`obs/tool-start`、`obs/tool-end` | 由 `event-bridge` 从 Capability 事件推导，只供界面显示，不落日志 |

界面只依赖 Agent、Capability 与观测三类事件即可绘制状态、工具流水与进度，
不需要读内部实现。观测事件是派生视图，内核不为其增加分支。

分发方式属于事件契约的一部分：

- `emit`：观察，不等待，无返回值。
- `waterfall`：环绕中间件，监听器必须调用 `next()` 才委托。
- `parallel`：并行等待。
- `serial`：按注册顺序等待。
- `bail`：第一个返回值终止链。

### 模型请求失败的可诊断性

适配器在拿到第一个流式帧之前就可能抛出（DNS 解析失败、连接被拒、TLS 失败）。
undici 此时只给出 `TypeError: fetch failed`，真正原因在其 `cause` 上。
`ctx.llm.stream` 会把这类异常的 `cause` 链渲染进 `message`，例如
`fetch failed: getaddrinfo ENOTFOUND relay.example`，否则界面只能显示一句无信息的
`fetch failed`。信号已中止时抛出的是取消而非故障，不套这层包装；渲染文本只用于
诊断展示，调用方应继续按异常类型与状态判断，不解析该文本。

### 模型请求的重试

适配器契约禁止自行重试，重试因此落在 `llm/stream` 瀑布这一层，
由 `@coridis/llm-retry` 提供（`cordis.yml` 里 `llm-retry` 一行）。策略有两条边界：

- **只重试首帧之前的传输故障**：连接被对端关闭（`UND_ERR_SOCKET`）、握手或响应头
  超时、5xx 与 429。已经产出过帧就立刻透传——重发会让界面上出现两遍相同文本。
- **信号中止时不重试**：抛出的只是取消，不是故障。

不可重试的错误（鉴权失败、参数非法）直接抛出。每次重试前发 `llm/retry` 事件，
启动器据此打印一行提示，免得用户只看到长时间无输出而以为卡死。

网关偶尔会以 200 返回一条**空消息**：既没有正文，也没有工具调用。它不是故障帧，
却让本轮直接结束、交不出答案，因此同样按「未产出内容」重发，受同一个 `maxAttempts`
约束。重发时正文与工具调用照常即时透传，只有 `usage` 与 `finish` 压到流末尾——
空返回的那次不会先记一笔用量，也不会先报一次结束。

流中途被取消、断连或重试放弃时，`usage` 同样要在抛出前交出：已经花掉的 token 不该
因为一次失败从统计里消失，否则整题会被记为「用量未知」。适配器各自负责在流异常时
交出已知用量（Anthropic 在 `message_start` 就带 `input_tokens`，中途取消也能交），
`llm-retry` 在失败退场前把已经压到 `tail` 的 `usage` 帧先吐出去再抛错，取消本身
照常向上传播。

这条策略解决的是瞬时抖动：长时间空闲（20 秒）、长输出流（45 秒 / 118 KB）实测都不
稳定复现断连，真正稳定复现的是**请求体过大**——链路单程 1.5–1.9 秒、上传 20–30 KB/s，
1 MB 请求体光是传上去就要一分多钟。因此上下文膨胀属于另一类问题，靠重试救不了。

### 截断续写

单次回复有 `max_tokens` 上限（默认 8192）。模型写到一半被截断时，适配器发出
`finish: 'length'`，而 `agent-loop` 见这一步没有工具调用就把它当成最终答案——
交出去的是一段话说一半的正文，没有任何提示。`@coridis/llm-continue`
（`cordis.yml` 里 `llm-continue` 一行）在 `llm/stream` 上包一层：拿到 `length`
就带着已写出的尾部正文再请求一次，要求接着写，把新内容拼在原文后面，
最多续 `maxContinuations` 轮。

续写那一次必须换 `messages`，而瀑布的 `next()` 固定转发原始事件参数，因此只能
重新进 `ctx.llm.stream`；请求上挂一个 Symbol 标记，监听器见到标记就原样放行。
工具调用被截断时不续写——续出来的 JSON 无法解析，这一类交给 `llm-retry` 处理。
一个正文字都没写出（`text` 为空）时同样不续写：没有断点可接，续写指令会把
「上一条被截断、请续写」的交接话术带进正文流，模型的自问自答式思考就可能被
调用方当成结果（识图时曾出现整段推理过程被当成图示文字交出）。

### 任务预算

`@coridis/task-budget`（`cordis.yml` 里 `task-budget` 一行）在 `agent/status` 上记本轮
开始时刻、在 `llm/stream` 瀑布最外层记每次模型响应的实测耗时，然后做四件事：

- **动态作答预留**：作答预留按本轮观测到的最慢一次模型响应乘 `reserveFactor` 计算，
  夹在 `minReserveMs` 与 `maxReserveMs` 之间。平台模型单步响应实测可达 40～57 秒，
  固定「剩 N 秒停工具」会在停下后连最后一次完整响应都写不完，照样被 180 秒杀掉；
- **预警窗口**（剩余时间低于 `warnMs` 与作答预留的较大者）在提示词末尾加一段：停止检索
  与重试，立即用已经拿到的信息作答，先给出唯一答案（一两个词或一句话），再简要补充依据
  与缺口；材料不足时也要在开头给出最佳猜测并标明不确定，且必须给出最终回复；
- **硬时限**（剩余时间低于作答预留）在 `tools/execute` 瀑布直接返回失败结果，
  不真正执行，并把工具声明整体撤下（`ctx.tools.restrict` 全 deny）。只拒绝调用还不够：
  模型会继续发起调用、拿到一句「已用尽」再发起一轮，每次都是一次完整计费请求，
  最终撞满步数而一个字都不交。撤下声明后它这一步只能写正文；新一轮开始时解除；
- **对外提供剩余时间与作答预留**：通过 `taskBudget` 服务（`ctx.taskBudget.remaining()`
  与 `ctx.taskBudget.reserve()`）交给工具，工具据此把自己这次调用的超时裁到
  「剩余时间减作答余量」，让已经开始的抓取、识图或检索也能在时限前收手。

依据是同一次跑分里的取舍：超时判零分，答错至少还有部分分。实测跑分平台单题限时
**180 秒**（`[1/5] ws-17A4DA · 限时 180 s`），因此 `totalMs` 取 160 秒。真实一轮里
18 道成功题的单步响应最长 40～57 秒，其中第 12 题（`final2024-D01CA3`）四次调用
分别用 40、49、23、57 秒，跑到剩 11 秒才停工具，最后那次响应没写完就撞上 180 秒；
改为动态预留后，前两次响应把作答预留抬到约 74 秒，第 2 次调用结束时剩 71 秒即停工具，
最后那次完整作答约 57 秒，预计 146 秒左右交卷。

## 5. 包依赖规则

1. Consumer 依赖 Definition 包，不依赖具体 Provider。
2. Provider 依赖 Definition 包，通过 `inject` 声明所需服务。
3. `agent-loop` 可以依赖所有 Definition，但不得直接 import 任何 Provider。
4. 包间引用使用包名（`@coridis/...`）；包内相对引用带显式后缀，
   NodeNext 下源文件写 `.js`（编译后一致）。
5. Provider 可以共用基类包（如 `llm-openai-compatible`），基类不注册服务。
6. 观测与记忆插件只订阅事件或贡献提示词段，不提供服务，也不修改内核。

## 6. 组合

一次启动由有序层叠加得到：

1. `cordis.yml`（默认装配，33 个插件）；
2. `web.yml`（Web 接缝、搜索/抓取后端与对应工具，可独立增删后端）；
3. profile 文件（存在时覆盖同 id、追加新 id）；
4. `--patch` 指定的覆盖层，可重复。

同 `id` 整行替换，新 `id` 追加。bundle 形态尚未实现。

加载顺序有一处必须注意：**逐行 `await ctx.plugin(...)`**。不等待时插件尚未激活，
紧接着发消息会找不到 provider。

## 7. 当前取舍

- **只做终端**：没有 Web UI、桌面端与 RPC 网关。
- **只做进程内会话**：JSONL 持久化、迁移与压缩后续再加。
- **采集是串行的**：没有任务队列与断点续跑，中断后需从头开始。
- **不做数据清洗**：重复记录、单位与日期格式原样输出。
- **不绕过访问控制**：遇到 robots 拒绝、401/403、验证码一律停止并说明原因。被拒绝时
  提示里给出命中的规则与 robots.txt 地址，并指出同一站点上允许抓取的分类页、详情页与
  站点地图地址——换合规入口继续，而不是反复重试被禁路径；整站禁止（`Disallow: /`）
  时直接说明该站整站不可抓，不再引导同站重试。
