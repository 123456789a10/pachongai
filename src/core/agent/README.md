# agent 参考源码

来源：[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/core/agent/src`，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04），共 8 个文件。许可证：MIT，见 [../LICENSE](../LICENSE)。

`index.ts` 已移除 Cordis 服务与工厂接入（`AgentRegistry`、`AgentFactory`、`setFactory` 与 `Context` 模块增强），只保留类型定义、纯函数导出与聚合导出；其余文件与上游一致。

## 模块职责

| 文件 | 职责 |
|---|---|
| `types.ts` | 可持久化的 agent 事件词汇与公共实体类型 |
| `runtime-types.ts` | 运行时选项、inbox、状态与 `agent/*` 事件契约 |
| `consumed-work.ts` | 从会话日志核算 turn 实际消费的工作 |
| `projection.ts` | Session 的 turn/step 边界投影 |
| `model-selection.ts` | 模型选择与选择投影 |
| `dispatch.ts` | agent 作用域的事件载体与分发辅助 |
| `archive-admission.ts` | Workspace 归档准入；服务移除后未接入 |
| `index.ts` | 类型、纯函数与公开符号的聚合导出 |

## 内部依赖

箭头指向被依赖方。实线是运行时导入或导出，虚线是 `import type`，编译后不产生模块加载。

```mermaid
flowchart TD
    types["types.ts<br/>事件词汇与公共类型"]
    consumed["consumed-work.ts<br/>工作消耗核算"]
    runtime["runtime-types.ts<br/>运行时类型与选项"]
    projection["projection.ts<br/>turn 边界投影"]
    selection["model-selection.ts<br/>模型选择"]
    dispatch["dispatch.ts<br/>事件分发"]
    archive["archive-admission.ts<br/>归档准入"]
    index["index.ts<br/>类型与导出聚合"]

    index --> types
    index --> runtime
    index --> consumed
    index -.-> projection
    index --> selection
    index --> dispatch

    runtime -.-> types
    selection -.-> runtime
    selection -.-> types
    projection -.-> types
    dispatch -.-> types
    archive -.-> types
```

分层结论：

- `types.ts` 是模块类型层的根；`runtime-types.ts`、`projection.ts`、`model-selection.ts`、`dispatch.ts`、`archive-admission.ts` 都以它的事件与实体类型为基础。
- `runtime-types.ts` 在 `types.ts` 之上补充运行时选项与 live 事件；`model-selection.ts` 同时依赖这两层。
- `consumed-work.ts` 内部零依赖，只读取 `dsh-session` 的事件类型。
- `archive-admission.ts` 只被上游的服务构造函数使用；服务移除后，它在参考副本中不再被 `index.ts` 引用。
- `index.ts` 现在只做类型与公开符号的聚合导出，不再实例化服务，也不再持有工厂。

## 对外依赖

### npm 与 workspace 包

| 包 | 导入符号 | 形式 | 使用模块 |
|---|---|---|---|
| `@deepseek-ai/cordis` | `Context`、`Events` | 仅类型 | `index.ts`、`archive-admission.ts`、`dispatch.ts`、`model-selection.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-scope` | `scopeTarget`、`Scoped` | 运行时 + 类型 | `dispatch.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-llm` | `boundContextSummary`、`createUserMessage`、`ContextFormed`、`LlmAttemptId`、`LlmCallConfig`、`LlmFailure`、`MessageId`、`ResolvedRetryPolicy`、`StreamChunk` | 运行时 + 类型 | `model-selection.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-llm/brand` | `ReasoningEffortId` | 运行时 + 类型 | `model-selection.ts`、`types.ts` |
| `@deepseek-ai/dsh-llm/types` | `UserMessage` | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-session` | `Session`、`SessionEvent`、`SessionId`、`SessionLogOffset`、`SessionSeq`、`UserMessage`、`TurnEndReason`、`AgentCancelCause`、`EpochHeader` | 仅类型 | `archive-admission.ts`、`consumed-work.ts`、`index.ts`、`model-selection.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-session/types` | `SessionId`、`SessionSeq`、`OptionalSessionSeq` | 仅类型 | `projection.ts`、`types.ts` |
| `@deepseek-ai/dsh-session-projection` | `ProjectionDefinition` | 仅类型 | `model-selection.ts`、`projection.ts` |
| `@deepseek-ai/dsh-system-prompt` | `AssembleContext`（模块增强） | 仅类型 | `dispatch.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-workspace` | `SessionActivity` | 仅类型 | `archive-admission.ts` |
| `@deepseek-ai/dsh-workspace/types` | 模块增强 | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-typert-protocol` | `TypertContext`、`TypertLookup` | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-util-values` | `JsonValue` | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-brand` | `brandNumber` | 运行时 | `projection.ts` |
| `zod` | `z` | 运行时 | `model-selection.ts`、`projection.ts` |

运行时真正会加载的外部模块只有 `@deepseek-ai/dsh-scope`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm/brand`、`@deepseek-ai/dsh-brand` 与 `zod`；Cordis 在本模块中只以类型出现，适配到本项目时可先只替换这批运行时依赖。
