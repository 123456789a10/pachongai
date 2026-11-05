# core 参考源码

本目录扁平复制了 [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的核心模块源码，作为接口与 Cordis 调用方式的参考。

- 上游提交：`fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04）
- 来源路径：`packages/core/<module>/src/*.ts`；`llm/` 来自 `packages/llm/llm/src/*.ts`
- 许可证：MIT，见 [LICENSE](LICENSE)

| 目录 | 上游包 | 文件数 |
|---|---|---|
| `agent/` | `@deepseek-ai/dsh-agent` | 8 |
| `agent-loop/` | `@deepseek-ai/dsh-agent-loop` | 6 |
| `llm/` | `@deepseek-ai/dsh-llm` | 13 |
| `scope/` | `@deepseek-ai/dsh-scope` | 2 |
| `session/` | `@deepseek-ai/dsh-session` | 10 |
| `system-prompt/` | `@deepseek-ai/dsh-system-prompt` | 1 |
| `tools/` | `@deepseek-ai/dsh-tools` | 9 |

`llm/` 不在 `packages/core` 下，但 agent、agent-loop 与 session 的事件契约直接引用它的 `Message`、`StreamChunk`、`LlmCallConfig` 等类型。产品需求中的自然语言理解、摘要聚合与字段规整都经由 `ctx.llm`，因此把它与核心模块放在一起，参考时才能自洽。

复制保持原样：文件内容与上游一致，仅去掉 `src/` 一层目录。导入仍指向上游包名（`@deepseek-ai/dsh-*`）和 `.ts` 扩展名，尚未接入本项目的构建与依赖，改动前需先完成适配。

## agent 模块依赖

下图只描述 `src/core/agent` 内部的依赖，箭头指向被依赖方。实线是运行时导入或导出，虚线是 `import type`，编译后不产生模块加载。

```mermaid
flowchart TD
    types["types.ts<br/>事件词汇与公共类型"]
    consumed["consumed-work.ts<br/>工作消耗核算"]
    runtime["runtime-types.ts<br/>运行时类型与选项"]
    projection["projection.ts<br/>turn 边界投影"]
    selection["model-selection.ts<br/>模型选择"]
    dispatch["dispatch.ts<br/>事件分发"]
    archive["archive-admission.ts<br/>归档准入"]
    index["index.ts<br/>Agent 服务与聚合导出"]

    index --> types
    index --> runtime
    index --> consumed
    index --> projection
    index --> selection
    index --> dispatch
    index --> archive

    runtime -.-> types
    selection -.-> runtime
    selection -.-> types
    projection -.-> types
    dispatch -.-> types
    archive -.-> types
```

分层结论：

- `types.ts` 是唯一的根，不依赖任何内部模块；其余七个模块都以它的事件与实体类型为共同语言。
- `runtime-types.ts` 在 `types.ts` 之上补充运行时选项与 live 事件；`model-selection.ts` 同时依赖这两层。
- `consumed-work.ts` 内部零依赖，只读取 `dsh-session` 的事件类型。
- `index.ts` 是唯一的聚合点，负责实例化 `AgentRegistry` 服务，并重新导出其余七个模块的公开符号。

## agent 对外依赖

### npm 与 workspace 包

| 包 | 导入符号 | 形式 | 使用模块 |
|---|---|---|---|
| `@deepseek-ai/cordis` | `Context`、`Service`、`FiberState`、`getTraceable`、`symbols`、`Fiber`、`Events` | 运行时 + 类型 | `index.ts`、`archive-admission.ts`、`dispatch.ts`、`model-selection.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-scope` | `scopeTarget`、`Scoped` | 运行时 + 类型 | `index.ts`、`dispatch.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-llm` | `boundContextSummary`、`createUserMessage`、`ContextFormed`、`LlmAttemptId`、`LlmCallConfig`、`LlmFailure`、`MessageId`、`ResolvedRetryPolicy`、`StreamChunk` | 运行时 + 类型 | `model-selection.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-llm/brand` | `ReasoningEffortId` | 运行时 + 类型 | `model-selection.ts`、`types.ts` |
| `@deepseek-ai/dsh-llm/types` | `UserMessage` | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-session` | `Session`、`SessionEvent`、`SessionId`、`SessionLogOffset`、`SessionSeq`、`UserMessage`、`TurnEndReason`、`AgentCancelCause`、`EpochHeader` | 仅类型 | `archive-admission.ts`、`consumed-work.ts`、`index.ts`、`model-selection.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-session/types` | `SessionId`、`SessionSeq`、`OptionalSessionSeq` | 仅类型 | `projection.ts`、`types.ts` |
| `@deepseek-ai/dsh-session-projection` | `ProjectionDefinition`、`ProjectionHandle` | 仅类型 | `index.ts`、`model-selection.ts`、`projection.ts` |
| `@deepseek-ai/dsh-system-prompt` | `AssembleContext`（模块增强） | 仅类型 | `dispatch.ts`、`runtime-types.ts` |
| `@deepseek-ai/dsh-workspace` | `SessionActivity` | 仅类型 | `archive-admission.ts` |
| `@deepseek-ai/dsh-workspace/types` | 模块增强 | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-typert-protocol` | `TypertContext`、`TypertLookup` | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-util-values` | `JsonValue` | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-brand` | `brandNumber` | 运行时 | `projection.ts` |
| `zod` | `z` | 运行时 | `model-selection.ts`、`projection.ts` |

### Node 内建

| 模块 | 导入符号 | 使用模块 |
|---|---|---|
| `node:async_hooks` | `AsyncLocalStorage` | `index.ts` |
| `node:util/types` | `isPromise` | `index.ts` |

运行时真正会加载的外部模块只有 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-scope`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm/brand`、`@deepseek-ai/dsh-brand`、`zod` 以及两个 Node 内建；其余全是类型导入，适配到本项目时可先只替换这批运行时依赖。
