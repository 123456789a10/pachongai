# agent 参考源码

来源：[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/core/agent/src`，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04），共 6 个文件。许可证：MIT，见 [../LICENSE](../LICENSE)。

`index.ts` 已移除 Cordis 服务与工厂接入（`AgentRegistry`、`AgentFactory`、`setFactory` 与 `Context` 模块增强），只保留类型定义、纯函数导出与聚合导出。另删除 `consumed-work.ts`（子代理工作量核算）与 `archive-admission.ts`（Workspace 归档准入），两者与爬虫 agent 无关；其余文件与上游一致。

## 模块职责

| 文件 | 职责 |
|---|---|
| `types.ts` | 可持久化的 agent 事件词汇与公共实体类型 |
| `runtime-types.ts` | 运行时选项、inbox、状态与 `agent/*` 事件契约 |
| `projection.ts` | Session 的 turn/step 边界投影 |
| `model-selection.ts` | 模型选择与选择投影 |
| `dispatch.ts` | agent 作用域的事件载体与分发辅助 |
| `index.ts` | 类型、纯函数与公开符号的聚合导出 |

## 内部依赖

箭头指向被依赖方。实线是运行时导入或导出，虚线是 `import type`，编译后不产生模块加载。

```mermaid
flowchart TD
    types["types.ts<br/>事件词汇与公共类型"]
    runtime["runtime-types.ts<br/>运行时类型与选项"]
    projection["projection.ts<br/>turn 边界投影"]
    selection["model-selection.ts<br/>模型选择"]
    dispatch["dispatch.ts<br/>事件分发"]
    index["index.ts<br/>类型与导出聚合"]

    index --> types
    index --> runtime
    index -.-> projection
    index --> selection
    index --> dispatch

    runtime -.-> types
    selection -.-> runtime
    selection -.-> types
    projection -.-> types
    dispatch -.-> types
```

分层结论：

- `types.ts` 是模块类型层的根；`runtime-types.ts`、`projection.ts`、`model-selection.ts`、`dispatch.ts` 都以它的事件与实体类型为基础。
- `runtime-types.ts` 在 `types.ts` 之上补充运行时选项与 live 事件；`model-selection.ts` 同时依赖这两层。
- `index.ts` 现在只做类型与公开符号的聚合导出，不再实例化服务，也不再持有工厂。

## 对外依赖

### npm 与 workspace 包

| 包 | 导入符号 | 形式 | 使用模块 |
|---|---|---|---|
| `@deepseek-ai/cordis` | `Context`、`Events` | 仅类型 | `index.ts`、`dispatch.ts`、`model-selection.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-scope` | `scopeTarget`、`Scoped` | 运行时 + 类型 | `dispatch.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-llm` | `boundContextSummary`、`createUserMessage`、`ContextFormed`、`LlmAttemptId`、`LlmCallConfig`、`LlmFailure`、`MessageId`、`ResolvedRetryPolicy`、`StreamChunk` | 运行时 + 类型 | `model-selection.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-llm/brand` | `ReasoningEffortId` | 运行时 + 类型 | `model-selection.ts`、`types.ts` |
| `@deepseek-ai/dsh-llm/types` | `UserMessage` | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-session` | `Session`、`SessionEvent`、`SessionId`、`SessionLogOffset`、`SessionSeq`、`UserMessage`、`AgentCancelCause`、`EpochHeader` | 仅类型 | `index.ts`、`model-selection.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-session/types` | `SessionId`、`SessionSeq`、`OptionalSessionSeq` | 仅类型 | `projection.ts`、`types.ts` |
| `@deepseek-ai/dsh-session-projection` | `ProjectionDefinition` | 仅类型 | `model-selection.ts`、`projection.ts` |
| `@deepseek-ai/dsh-system-prompt` | `AssembleContext`（模块增强） | 仅类型 | `dispatch.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-workspace/types` | 模块增强 | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-typert-protocol` | `TypertContext`、`TypertLookup` | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-util-values` | `JsonValue` | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-brand` | `brandNumber` | 运行时 | `projection.ts` |
| `zod` | `z` | 运行时 | `model-selection.ts`、`projection.ts` |

运行时真正会加载的外部模块只有 `@deepseek-ai/dsh-scope`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm/brand`、`@deepseek-ai/dsh-brand` 与 `zod`；Cordis 在本模块中只以类型出现，适配到本项目时可先只替换这批运行时依赖。

## 防御性与冗余评估

| 内容 | 判断 |
|---|---|
| `dispatch.ts` | 可整文件删除。它提供 scoped 事件载体与提示词装配上下文；项目自有实现直接使用 `ctx.emit`，没有 scoped 上下文。删除后需同步移除 `index.ts` 的导出。 |
| `model-selection.ts` | 可整文件删除。模型热切换、选择投影与上下文摘要服务多模型 UI；当前爬虫 Agent 在创建时固定 provider/model。 |
| `projection.ts` | 可整文件删除。它依赖 `session-projection` 维护 turn/step 边界；当前 session 没有投影层。 |
| `types.ts`、`runtime-types.ts` | 保留。它们是 Agent 契约与事件词汇；可进一步裁剪 inbox、maintenance、streaming 等字段。 |
| `index.ts` | 保留。已移除服务与工厂，只做类型与纯函数聚合。 |

结论：agent 不能整模块删除，它是驱动方的契约。若最小化，删除 `dispatch`、`model-selection`、`projection`，只留 `types`、`runtime-types`、`index`，可从 1,057 行压到 300 行以内。
