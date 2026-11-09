# agent-loop 参考源码

来源：[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/core/agent-loop/src`，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04）。许可证：MIT，见 [../LICENSE](../LICENSE)。

保留 turn/step 驱动、持久 inbox、运行时上下文与生命周期；已删除 `assistant-stream.ts`（实时流式帧发布）。当前共 5 个文件、1,964 行。

## 模块职责

| 文件 | 行数 | 职责 |
|---|---|---|
| `index.ts` | 835 | `AgentLoop` 服务、工厂、配置启动、会话恢复与生命周期 |
| `agent.ts` | 722 | `ReactLoopAgent`：turn/step 状态机、取消、inbox 唤醒 |
| `inbox.ts` | 232 | 持久 inbox 投影（zod 校验）与命令门面 |
| `runtime-context.ts` | 169 | system prompt 与运行时上下文的 surface 投影 |
| `constants.ts` | 6 | 默认并行工具调用上限 |

## 内部依赖

箭头指向被依赖方。实线是运行时导入或导出，虚线是 `import type`。

```mermaid
flowchart TD
    constants["constants.ts<br/>并行上限"]
    inbox["inbox.ts<br/>持久 inbox"]
    runtime["runtime-context.ts<br/>上下文投影"]
    agent["agent.ts<br/>ReactLoopAgent"]
    index["index.ts<br/>AgentLoop 服务"]

    index --> agent
    index --> constants
    index --> inbox
    index --> runtime

    agent --> inbox
    agent --> runtime
```

`index.ts` 是唯一入口，创建并持有 `ReactLoopAgent`；`agent.ts` 负责请求与工具循环，inbox 与 runtime-context 各自维护一份持久投影。

## 对外依赖

| 包 | 主要符号 | 形式 | 使用模块 |
|---|---|---|---|
| `@deepseek-ai/cordis` | `Context`、`Service`、`FiberState` | 运行时 + 类型 | `index.ts`、`agent.ts` |
| `@deepseek-ai/dsh-agent` | `AgentModel`、`agentEvents`、`assembleContextFor`、`modelSelectionProjectionDefinition` 及 Agent 类型 | 运行时 + 类型 | `index.ts`、`agent.ts`、`inbox.ts` |
| `@deepseek-ai/dsh-llm` | `AssistantStreamAccumulator`、`BlockAssembler`、`LlmError`、`createAssistantMessage`、`createDeveloperMessage`、`errorChain`、`markAgentLoopRequest` | 运行时 + 类型 | `agent.ts`、`inbox.ts`、`index.ts`、`runtime-context.ts` |
| `@deepseek-ai/dsh-session` | `Session`、`SessionEvent`、`SessionSeq`、`canonicalHeader`、`headerEquals`、`ToolCallRecovery`、`interruptedTurnClosers`、`SessionPreparation` | 运行时 + 类型 | `agent.ts`、`inbox.ts`、`index.ts`、`runtime-context.ts` |
| `@deepseek-ai/dsh-session-projection` | `ProjectionDefinition`、`ProjectionHandle` | 仅类型 | `inbox.ts`、`index.ts` |
| `@deepseek-ai/dsh-session-persistence` | `SessionPersistence`、`SessionHandle`、`SessionPersistenceNotFoundError` | 运行时 + 类型 | `index.ts` |
| `@deepseek-ai/dsh-system-prompt` | `PromptAssembly`、`renderPrompt`、`joinContextSections`、`renderContextSections` | 运行时 + 类型 | `agent.ts` |
| `@deepseek-ai/dsh-tools` | `ToolActivationError`、`ToolBatchExecutionError`、`ResolvedToolSet` | 运行时 + 类型 | `agent.ts` |
| `@deepseek-ai/dsh-scope` | `Scope`、`createScope` | 运行时 + 类型 | `agent.ts` |
| `@deepseek-ai/dsh-util-values` | `assertNever`、`deepFreeze` | 运行时 | `agent.ts`、`index.ts` |
| `@deepseek-ai/dsh-brand` | `brandString` | 运行时 | `index.ts` |
| `@deepseek-ai/schemastery` | `z` | 运行时 | `index.ts` |
| `@deepseek-ai/cosmokit` | `Volatile` | 仅类型 | `index.ts` |
| `zod` | `z` | 运行时 | `inbox.ts` |
| `node:crypto` | `randomUUID` | 运行时 | `index.ts` |

## 防御性与冗余评估

| 内容 | 判断 |
|---|---|
| `runtime-context.ts` | 可整文件删除。它只服务 system prompt 的 surface 替换与运行时上下文快照；删除后需要把 `agent.ts` 的提示词提交简化为一次追加。 |
| `inbox.ts` | 可替换而非直接删除。zod 校验与 `toSpliced` 边界检查服务持久 inbox；最简实现用普通数组队列即可，但 `agent.ts` 的 `send` / `inject` / `steer` 需要同步改写。 |
| `index.ts` 的 `FactoryOwnership`、`raceAbort`、launcher 身份、restore/drain | 高防御性。服务插件卸载、并发创建与持久化恢复；当前爬虫核心不需要，裁剪需要重写启动流程。 |
| `agent.ts` 的 `runMaintenance`、唤醒闩锁、`whenIdle`、`frozenMessages` | 高防御性。服务多轮交互与取消竞态；一次性爬取可以删除，但会改变 `Agent` 契约。 |
| `assistant-stream.ts` | 已删除。实时帧对 crawler 核心没有价值。 |

结论：agent-loop 不能整模块删除，它是驱动的本体。若继续最小化，先删 `runtime-context.ts`，再用普通队列替换 `inbox.ts`；`index.ts` 与 `agent.ts` 只能按功能裁剪。
