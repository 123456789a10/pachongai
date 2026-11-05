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

## 2. 运行时对象图

```text
                       ┌──────────────────┐
                       │   @coridis/cli   │
                       └────────┬─────────┘
                                │ 读取 cordis.yml
                       ┌────────▼─────────┐
                       │  Cordis Loader   │
                       └────────┬─────────┘
        ┌───────────────────────┼────────────────────────┐
        │                       │                        │
   core services          capability seams          consumers
   sessions               llm  (adapters)           tool-fs
   systemPrompt           fs   (providers)          tool-web
   tools                  web  (providers)          tool-executor-native
   agents                 
   agentLoop  ◄──────────── 读取上面四类服务
```

`agent-loop` 是唯一同时依赖多个服务的驱动；它不实现工具、模型或文件 I/O，
只负责时序、状态与事件提交。

## 3. Turn / Step 流程

- **step**：一次模型请求 + 它发起的工具调用。
- **turn**：零或多个 step；从认领第一条输入开始，到不再欠任何工作时结束。

```text
turn/start
  认领下一条输入与一条排队消息
  快照模型选择；组装提示词段 + 本步准入的工具 schema
  -> agent/pre-step
     拒绝，或首个 enter 被改写为空 -> 无 step 地关闭 turn
     step/start
     agent/request -> prepareCall
     提交 user/message；写 request/header 与 request/context
     从日志冻结模型历史
     llm/stream（瀑布）-> 累积 chunk 后提交 assistant/message 或 assistant/attempt
     tool/call* -> tools/pre-execute -> tools/execute -> tools/post-execute -> tool/result*
     step/end
     还有工具欠一次请求，或新输入到达 -> 下一个 step
  -> agent/turn-stopping
turn/end
```

骨架阶段不要求一次实现全部拦截点，但事件名称与域必须稳定，避免后续迁移。

## 4. 事件域

| 域 | 例子 | 用途 |
|---|---|---|
| Session 事件 | `turn/start`、`assistant/message`、`tool/result` | 持久事实，写入日志，可重放 |
| Agent 事件 | `agent/pre-step`、`agent/request`、`agent/turn-stopping` | 观察或拦截进行中的工作 |
| Capability 事件 | `fs/*`、`tools/*`、`llm/stream` | 给接缝附加策略与适配器，不依赖 loop |

分发方式属于事件契约的一部分：

- `emit`：观察，不等待，无返回值。
- `waterfall`：环绕中间件，监听器必须调用 `next()` 才委托。
- `parallel`：并行等待。
- `serial`：按注册顺序等待。
- `bail`：第一个返回值终止链。

## 5. 包依赖规则

1. Consumer 依赖 Definition 包，不依赖具体 Provider。
2. Provider 依赖 Definition 包，通过 `inject` 声明所需服务。
3. Bundle 只依赖装配行，不 import 运行时实现。
4. `agent-loop` 可以依赖所有 Definition，但不得直接 import 任何 Provider。
5. 包间引用使用包名（`@coridis/...`），包内相对引用保留 `.ts` / `.js` 显式后缀。

## 6. 组合与 patch

一次启动是一个插件树，由有序层叠加得到：

1. profile 声明的 bundle 列表；
2. profile 自己的 `cordis.patch.yml`；
3. 用户 patch 与 `--patch` 覆盖层。

patch 按 `id` 整行替换配置，或插入新行。当前骨架只有一层 `cordis.yml`；
`packages/bundle/base/cordis.patch.yml` 先作为目标形态存在，组合器落地后接管。

## 7. 当前取舍

- **只做终端**：没有 Web UI、桌面端与 RPC 网关。
- **只做进程内会话**：JSONL 持久化、迁移与压缩后续再加。
- **暂不做沙箱与审批**：`fs-local` 的 `cwd` 只是解析基准，不是安全边界；
  需要隔离时新增 `fs-sandbox` 与工具执行策略插件，而不是修改现有工具。
- **单一执行器**：先实现 native；PTC 需要独立的代码生成与进程隔离，不放进首版。
- **单 provider 起步**：DeepSeek 模型 + DeepSeek 搜索 + 匿名抓取，足以跑通最小闭环。
